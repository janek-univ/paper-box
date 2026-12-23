/* Paper Box – vstup: klávesnica, diaľkový ovládač (keyCode), gamepad, dotyk a myš */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  var DEADZONE = 0.55;      // mŕtva zóna ľavého sticku
  var SWIPE_MIN = 24;       // min. vzdialenosť pre swipe (CSS px)
  var TAP_MAX = 10;         // max. pohyb pre tap (CSS px)
  var POLL_MS = 16;         // interval pollovania gamepadu

  // ---- klasifikácia klávesov (code → key → keyCode fallback) ----
  function dirFromCode(code) {
    switch (code) {
      case 'ArrowUp': case 'KeyW': return 'up';
      case 'ArrowDown': case 'KeyS': return 'down';
      case 'ArrowLeft': case 'KeyA': return 'left';
      case 'ArrowRight': case 'KeyD': return 'right';
      default: return null;
    }
  }

  function typeFromCode(code) {
    switch (code) {
      case 'Enter': case 'NumpadEnter': case 'Space': case 'DPAD_CENTER': return 'confirm';
      case 'Escape': case 'KeyP': return 'pause';
      case 'KeyM': return 'mute';
      case 'KeyR': return 'restart';
      default: return null;
    }
  }

  function dirFromKey(key) {
    switch (key) {
      case 'ArrowUp': case 'Up': case 'w': case 'W': return 'up';
      case 'ArrowDown': case 'Down': case 's': case 'S': return 'down';
      case 'ArrowLeft': case 'Left': case 'a': case 'A': return 'left';
      case 'ArrowRight': case 'Right': case 'd': case 'D': return 'right';
      default: return null;
    }
  }

  function typeFromKey(key) {
    switch (key) {
      case 'Enter': case ' ': case 'Spacebar': return 'confirm';
      case 'Escape': case 'Esc': case 'p': case 'P': return 'pause';
      case 'm': case 'M': return 'mute';
      case 'r': case 'R': return 'restart';
      default: return null;
    }
  }

  function dirFromNum(kc) {
    switch (kc) {
      case 38: case 87: return 'up';
      case 40: case 83: return 'down';
      case 37: case 65: return 'left';
      case 39: case 68: return 'right';
      default: return null;
    }
  }

  function typeFromNum(kc) {
    switch (kc) {
      case 13: case 23: case 66: case 160: return 'confirm';
      case 27: case 80: case 179: return 'pause';
      case 77: return 'mute';
      case 82: return 'restart';
      default: return null;
    }
  }

  // Vráti { type: 'dir', dir } | { type: 'confirm'|'pause'|'mute'|'restart' } | null
  function classify(ev) {
    var code = ev.code || '';
    if (code === 'Unidentified' || code === 'Unknown') code = '';
    var key = ev.key || '';
    if (key === 'Unidentified' || key === 'Unknown' || key === 'Dead' || key === 'Process') key = '';
    var kc = ev.keyCode || ev.which || 0;
    var d, t;

    if (code) {
      d = dirFromCode(code);
      if (d) return { type: 'dir', dir: d };
      t = typeFromCode(code);
      if (t) return { type: t };
    }
    if (key) {
      d = dirFromKey(key);
      if (d) return { type: 'dir', dir: d };
      t = typeFromKey(key);
      if (t) return { type: t };
    }
    // keyCode fallback len pre staré WebView / TV diaľkové ovládače bez code aj key
    if (!code && !key && kc) {
      d = dirFromNum(kc);
      if (d) return { type: 'dir', dir: d };
      t = typeFromNum(kc);
      if (t) return { type: t };
    }
    return null;
  }

  function hasModifier(ev) {
    return !!(ev.ctrlKey || ev.metaKey || ev.altKey);
  }

  function isPreventable(ev) {
    return !!ev && typeof ev.preventDefault === 'function';
  }

  // ---- bod dotyku ----
  function pointOf(t) {
    return {
      x: (t && typeof t.clientX === 'number') ? t.clientX : (t && typeof t.pageX === 'number' ? t.pageX : 0),
      y: (t && typeof t.clientY === 'number') ? t.clientY : (t && typeof t.pageY === 'number' ? t.pageY : 0)
    };
  }

  function findTouch(list, id) {
    if (!list) return null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].identifier === id) return list[i];
    }
    return null;
  }

  // ---- gamepad ----
  function btn(gp, idx) {
    try {
      var b = gp && gp.buttons ? gp.buttons[idx] : null;
      if (!b) return false;
      if (typeof b === 'number') return b > 0.5;
      if (typeof b.pressed === 'boolean') return b.pressed;
      return typeof b.value === 'number' && b.value > 0.5;
    } catch (e) {
      return false;
    }
  }

  function axisVal(gp, idx) {
    try {
      var v = gp && gp.axes ? gp.axes[idx] : 0;
      return (typeof v === 'number' && isFinite(v)) ? v : 0;
    } catch (e) {
      return 0;
    }
  }

  function padDir(gp) {
    if (btn(gp, 12)) return 'up';
    if (btn(gp, 13)) return 'down';
    if (btn(gp, 14)) return 'left';
    if (btn(gp, 15)) return 'right';
    var ax = axisVal(gp, 0);
    var ay = axisVal(gp, 1);
    if (Math.abs(ax) > DEADZONE || Math.abs(ay) > DEADZONE) {
      if (Math.abs(ax) >= Math.abs(ay)) return ax > 0 ? 'right' : 'left';
      return ay > 0 ? 'down' : 'up';
    }
    return null;
  }

  // ---- továreň ----
  PB.Input = PB.Input || {};
  PB.Input.create = function (handlers) {
    var h = handlers || {};
    var destroyed = false;
    var win = root;
    var hasEvents = !!win && typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function';

    function safeCall(fn, a, b) {
      if (destroyed) return;
      if (typeof fn !== 'function') return;
      try { fn(a, b); } catch (e) { /* chyba handlera nesmie zhodiť vstup */ }
    }

    // súradnice kliknutia/ťuknutia (pre ovládanie virtuálnym kurzorom v TV prehliadači)
    function coord(v) { return (typeof v === 'number' && isFinite(v)) ? v : undefined; }

    // ---- klávesnica ----
    function onKeyDown(ev) {
      if (destroyed || !ev) return;
      if (hasModifier(ev)) return;
      var a = classify(ev);
      if (!a) return;
      if (isPreventable(ev)) ev.preventDefault();
      if (a.type === 'dir') {
        safeCall(h.onDir, a.dir);   // auto-repeat klávesnice je povolený
        return;
      }
      if (ev.repeat) return;
      if (a.type === 'confirm') safeCall(h.onConfirm);
      else if (a.type === 'pause') safeCall(h.onPause);
      else if (a.type === 'mute') safeCall(h.onMute);
      else if (a.type === 'restart') safeCall(h.onRestart);
    }

    function onKeyUp(ev) {
      if (destroyed || !ev) return;
      if (hasModifier(ev)) return;
      var a = classify(ev);
      if (a && isPreventable(ev)) ev.preventDefault();
    }

    // ---- myš ----
    function onClick(ev) {
      if (destroyed || !ev) return;
      if (hasModifier(ev)) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      safeCall(h.onConfirm, coord(ev.clientX), coord(ev.clientY));
    }

    // ---- dotyk (swipe > 24 px → onDir, tap < 10 px → onConfirm) ----
    var touch = null;

    function onTouchStart(ev) {
      if (destroyed || !ev) return;
      if (touch) { if (isPreventable(ev)) ev.preventDefault(); return; }
      var list = ev.changedTouches || ev.touches;
      if (!list || !list.length) return;
      var t = list[0];
      var p = pointOf(t);
      touch = { id: t.identifier, x0: p.x, y0: p.y, done: false };
      if (isPreventable(ev)) ev.preventDefault();
    }

    function onTouchMove(ev) {
      if (destroyed || !touch || !ev) return;
      var t = findTouch(ev.touches, touch.id) || findTouch(ev.changedTouches, touch.id);
      if (!t) return;
      if (isPreventable(ev)) ev.preventDefault();
      if (touch.done) return;
      var p = pointOf(t);
      var dx = p.x - touch.x0, dy = p.y - touch.y0;
      if (dx * dx + dy * dy > SWIPE_MIN * SWIPE_MIN) {
        touch.done = true;
        var dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
        safeCall(h.onDir, dir);
      }
    }

    function onTouchEnd(ev) {
      if (destroyed || !touch || !ev) return;
      var cur = touch;
      var t = findTouch(ev.changedTouches, cur.id);
      if (isPreventable(ev)) ev.preventDefault();
      if (t && !cur.done) {
        var p = pointOf(t);
        var dx = p.x - cur.x0, dy = p.y - cur.y0;
        var d2 = dx * dx + dy * dy;
        if (d2 > SWIPE_MIN * SWIPE_MIN) {
          var dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
          safeCall(h.onDir, dir);
        } else if (d2 < TAP_MAX * TAP_MAX) {
          safeCall(h.onConfirm, p.x, p.y);
        }
      }
      touch = null;
    }

    function onTouchCancel(ev) {
      if (!touch) return;
      if (ev && isPreventable(ev)) ev.preventDefault();
      touch = null;
    }

    // ---- gamepad (edge-triggered) ----
    var pad = { index: -1, dir: null, confirm: false, p9: false, p8: false };

    function resetPad() {
      pad.index = -1;
      pad.dir = null;
      pad.confirm = false;
      pad.p9 = false;
      pad.p8 = false;
    }

    function pollPad() {
      if (destroyed) return;
      try {
        var nav = win.navigator;
        if (!nav || typeof nav.getGamepads !== 'function') { resetPad(); return; }
        var pads = nav.getGamepads();
        if (!pads) { resetPad(); return; }
        var gp = null, gi = -1;
        for (var i = 0; i < pads.length; i++) {
          var cand = null;
          try { cand = pads[i]; } catch (e) { cand = null; }
          if (cand && cand.connected !== false) { gp = cand; gi = i; break; }
        }
        if (!gp) { resetPad(); return; }
        if (pad.index !== gi) {
          resetPad();
          pad.index = gi;
        }

        var dir = padDir(gp);
        if (dir !== pad.dir) {
          pad.dir = dir;
          if (dir) safeCall(h.onDir, dir);
        }

        var b0 = btn(gp, 0), b9 = btn(gp, 9), b8 = btn(gp, 8);
        if (b0 && !pad.confirm) safeCall(h.onConfirm);
        pad.confirm = b0;
        if ((b9 && !pad.p9) || (b8 && !pad.p8)) safeCall(h.onPause);
        pad.p9 = b9;
        pad.p8 = b8;
      } catch (e) { /* poll nesmie vyhodiť výnimku */ }
    }

    // ---- registrácia listenerov ----
    if (hasEvents) {
      win.addEventListener('keydown', onKeyDown, false);
      win.addEventListener('keyup', onKeyUp, false);
      win.addEventListener('click', onClick, false);
      win.addEventListener('touchstart', onTouchStart, { passive: false });
      win.addEventListener('touchmove', onTouchMove, { passive: false });
      win.addEventListener('touchend', onTouchEnd, { passive: false });
      win.addEventListener('touchcancel', onTouchCancel, { passive: false });
    }

    var pollTimer = null;
    if (typeof win.setInterval === 'function') {
      try { pollTimer = win.setInterval(pollPad, POLL_MS); } catch (e) { pollTimer = null; }
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (hasEvents) {
        try {
          win.removeEventListener('keydown', onKeyDown, false);
          win.removeEventListener('keyup', onKeyUp, false);
          win.removeEventListener('click', onClick, false);
          win.removeEventListener('touchstart', onTouchStart, { passive: false });
          win.removeEventListener('touchmove', onTouchMove, { passive: false });
          win.removeEventListener('touchend', onTouchEnd, { passive: false });
          win.removeEventListener('touchcancel', onTouchCancel, { passive: false });
        } catch (e) { /* ignore */ }
      }
      if (pollTimer !== null && pollTimer !== undefined) {
        try { win.clearInterval(pollTimer); } catch (e) { /* ignore */ }
        pollTimer = null;
      }
      touch = null;
      resetPad();
      h = {};
    }

    return { destroy: destroy };
  };
})(typeof window !== 'undefined' ? window : globalThis);
