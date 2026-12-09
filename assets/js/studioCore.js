/**
 * RENTAL GATE CRM — Pure UI Studio, Command Palette & Kanban Helpers (UMD)
 * Shared by Browser Studios (Excel Designer, 3-Zone PDF Studio, Spotlight Palette, Kanban) & Node Unit Tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.RGCrmStudioCore = factory(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  var EXCEL_PRESETS = [
    {
      id: 'executive_report',
      nameAr: 'التقرير التنفيذي (الهوية الرسمية)',
      nameEn: 'Executive Report (Official Brand)',
      bannerColor: '#D9232A',
      headerColor: '#303030',
      accentColor: '#D9232A',
      zebraColor: '#F8F9FA',
      summaryBgColor: '#FDF2F2',
      borderColor: '#DADDE2',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#1F2937',
      headerFontSize: 11,
      bodyFontSize: 10.5,
      rowDensity: 'normal',
      orientation: 'landscape',
      showSummaryRibbon: true,
      showTotalsRow: true
    },
    {
      id: 'financial_report',
      nameAr: 'التقرير المالي والمبالغ',
      nameEn: 'Financial Report',
      bannerColor: '#303030',
      headerColor: '#1F2937',
      accentColor: '#D9232A',
      zebraColor: '#F3F4F6',
      summaryBgColor: '#FEF2F2',
      borderColor: '#CBD5E1',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#111827',
      headerFontSize: 11,
      bodyFontSize: 10,
      rowDensity: 'compact',
      orientation: 'landscape',
      showSummaryRibbon: true,
      showTotalsRow: true
    },
    {
      id: 'reservations_report',
      nameAr: 'تقرير الحجوزات والتشغيل',
      nameEn: 'Reservations Report',
      bannerColor: '#D9232A',
      headerColor: '#292929',
      accentColor: '#B81722',
      zebraColor: '#F9FAFB',
      summaryBgColor: '#FFF5F5',
      borderColor: '#E5E7EB',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#1F2937',
      headerFontSize: 11,
      bodyFontSize: 10.5,
      rowDensity: 'comfortable',
      orientation: 'landscape',
      showSummaryRibbon: true,
      showTotalsRow: true
    },
    {
      id: 'fleet_report',
      nameAr: 'تقرير الأسطول والفروع',
      nameEn: 'Fleet Report',
      bannerColor: '#1E293B',
      headerColor: '#334155',
      accentColor: '#D9232A',
      zebraColor: '#F8FAFC',
      summaryBgColor: '#F1F5F9',
      borderColor: '#CBD5E1',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#0F172A',
      headerFontSize: 10.5,
      bodyFontSize: 10,
      rowDensity: 'normal',
      orientation: 'landscape',
      showSummaryRibbon: true,
      showTotalsRow: true
    },
    {
      id: 'customer_report',
      nameAr: 'تقرير سجل العملاء',
      nameEn: 'Customer Report',
      bannerColor: '#B81722',
      headerColor: '#303030',
      accentColor: '#D9232A',
      zebraColor: '#F9FAFB',
      summaryBgColor: '#FDF2F2',
      borderColor: '#E2E8F0',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#1F2937',
      headerFontSize: 11,
      bodyFontSize: 10.5,
      rowDensity: 'comfortable',
      orientation: 'portrait',
      showSummaryRibbon: true,
      showTotalsRow: true
    },
    {
      id: 'minimal_clean',
      nameAr: 'تصميم بسيط نظيف',
      nameEn: 'Minimal Clean',
      bannerColor: '#292929',
      headerColor: '#4B5563',
      accentColor: '#D9232A',
      zebraColor: '#FFFFFF',
      summaryBgColor: '#F9FAFB',
      borderColor: '#E5E7EB',
      headerTextColor: '#FFFFFF',
      bodyTextColor: '#111827',
      headerFontSize: 10.5,
      bodyFontSize: 10,
      rowDensity: 'normal',
      orientation: 'auto',
      showSummaryRibbon: false,
      showTotalsRow: true
    }
  ];

  function hexToArgb(hex, fallback) {
    var raw = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9A-Fa-f]{6}$/.test(raw)) {
      return 'FF' + raw.toUpperCase();
    }
    if (/^[0-9A-Fa-f]{8}$/.test(raw)) {
      return raw.toUpperCase();
    }
    return fallback || 'FFD9232A';
  }

  function normalizeColumnEntry(col, idx) {
    var c = col || {};
    var key = String(c.key || ('col_' + idx));
    return {
      key: key,
      label: String(c.label || key),
      labelEn: String(c.labelEn || c.label || key),
      visible: c.visible !== false,
      width: (c.width !== undefined && c.width !== null && Number(c.width) > 0) ? Math.max(8, Math.min(80, Number(c.width))) : null,
      align: (c.align === 'left' || c.align === 'center' || c.align === 'right') ? c.align : 'auto',
      formatType: c.formatType || 'auto'
    };
  }

  function getPresetById(presetId) {
    for (var i = 0; i < EXCEL_PRESETS.length; i++) {
      if (EXCEL_PRESETS[i].id === presetId) return EXCEL_PRESETS[i];
    }
    return EXCEL_PRESETS[0];
  }

  function createDefaultExcelDesignerConfig(columns, overrides) {
    var basePreset = getPresetById((overrides && overrides.presetId) || 'executive_report');
    var cols = Array.isArray(columns) ? columns.map(normalizeColumnEntry) : [];
    var cfg = {
      presetId: basePreset.id,
      bannerColor: basePreset.bannerColor,
      headerColor: basePreset.headerColor,
      accentColor: basePreset.accentColor,
      zebraColor: basePreset.zebraColor,
      summaryBgColor: basePreset.summaryBgColor,
      borderColor: basePreset.borderColor,
      headerTextColor: basePreset.headerTextColor,
      bodyTextColor: basePreset.bodyTextColor,
      headerFontSize: basePreset.headerFontSize,
      bodyFontSize: basePreset.bodyFontSize,
      rowDensity: basePreset.rowDensity,
      orientation: basePreset.orientation,
      paperSize: 9,
      marginPreset: 'normal',
      showSummaryRibbon: basePreset.showSummaryRibbon !== false,
      showTotalsRow: basePreset.showTotalsRow !== false,
      freezeHeader: true,
      autoFilter: true,
      showGridLines: true,
      columns: cols
    };
    if (overrides && typeof overrides === 'object') {
      Object.keys(overrides).forEach(function (k) {
        if (k === 'columns' && Array.isArray(overrides.columns)) {
          cfg.columns = overrides.columns.map(normalizeColumnEntry);
        } else if (overrides[k] !== undefined) {
          cfg[k] = overrides[k];
        }
      });
    }
    return cfg;
  }

  function applyExcelPreset(config, presetId) {
    var p = getPresetById(presetId);
    var cur = config ? Object.assign({}, config) : createDefaultExcelDesignerConfig([]);
    cur.presetId = p.id;
    cur.bannerColor = p.bannerColor;
    cur.headerColor = p.headerColor;
    cur.accentColor = p.accentColor;
    cur.zebraColor = p.zebraColor;
    cur.summaryBgColor = p.summaryBgColor;
    cur.borderColor = p.borderColor;
    cur.headerTextColor = p.headerTextColor;
    cur.bodyTextColor = p.bodyTextColor;
    cur.headerFontSize = p.headerFontSize;
    cur.bodyFontSize = p.bodyFontSize;
    cur.rowDensity = p.rowDensity;
    cur.orientation = p.orientation;
    cur.showSummaryRibbon = p.showSummaryRibbon !== false;
    cur.showTotalsRow = p.showTotalsRow !== false;
    return cur;
  }

  function cloneValue(val) {
    return JSON.parse(JSON.stringify(val));
  }

  function createUndoHistory(initialState, maxDepth) {
    var limit = Math.max(5, Number(maxDepth || 30));
    var past = [];
    var present = cloneValue(initialState);
    var future = [];

    return {
      current: function () {
        return cloneValue(present);
      },
      canUndo: function () {
        return past.length > 0;
      },
      canRedo: function () {
        return future.length > 0;
      },
      push: function (nextState) {
        var prevJson = JSON.stringify(present);
        var nextClone = cloneValue(nextState);
        if (JSON.stringify(nextClone) === prevJson) return present;
        past.push(present);
        if (past.length > limit) past.shift();
        present = nextClone;
        future = [];
        return cloneValue(present);
      },
      undo: function () {
        if (!past.length) return cloneValue(present);
        future.unshift(present);
        present = past.pop();
        return cloneValue(present);
      },
      redo: function () {
        if (!future.length) return cloneValue(present);
        past.push(present);
        present = future.shift();
        return cloneValue(present);
      },
      reset: function (nextInitial) {
        past = [];
        present = cloneValue(nextInitial);
        future = [];
        return cloneValue(present);
      }
    };
  }

  function reorderColumns(columns, fromKey, toKey) {
    if (!Array.isArray(columns) || !fromKey || !toKey || fromKey === toKey) {
      return Array.isArray(columns) ? columns.slice() : [];
    }
    var list = columns.slice();
    var fromIdx = -1;
    var toIdx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === fromKey) fromIdx = i;
      if (list[i].key === toKey) toIdx = i;
    }
    if (fromIdx === -1 || toIdx === -1) return list;
    var moved = list.splice(fromIdx, 1)[0];
    list.splice(toIdx, 0, moved);
    return list;
  }

  function moveColumnByStep(columns, key, dir) {
    if (!Array.isArray(columns)) return [];
    var list = columns.slice();
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === key) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return list;
    var targetIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= list.length) return list;
    var tmp = list[idx];
    list[idx] = list[targetIdx];
    list[targetIdx] = tmp;
    return list;
  }

  function normalizeSavedTemplates(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (it) {
      return it && typeof it === 'object' && it.id && it.name && it.config;
    }).slice(0, 20);
  }

  function upsertSavedTemplate(list, template) {
    var existing = normalizeSavedTemplates(list);
    if (!template || !template.name || !template.config) return existing;
    var id = String(template.id || ('tpl_' + Date.now()));
    var entry = {
      id: id,
      name: String(template.name).trim().slice(0, 60),
      updatedAt: template.updatedAt || new Date().toISOString(),
      config: cloneValue(template.config)
    };
    var filtered = existing.filter(function (it) { return it.id !== id; });
    filtered.unshift(entry);
    return filtered.slice(0, 20);
  }

  function deleteSavedTemplate(list, id) {
    return normalizeSavedTemplates(list).filter(function (it) { return it.id !== id; });
  }

  function filterCommandItems(items, query, lang) {
    var q = String(query || '').trim().toLowerCase();
    var list = Array.isArray(items) ? items.slice() : [];
    var isEn = lang === 'en';
    var out = [];

    if (!q) {
      return list;
    }

    // Dynamic query actions if typing a booking/ID number
    if (/^#?[0-9]{2,}$/.test(q) || q.length >= 2) {
      var cleanNum = q.replace(/^#/, '');
      if (/^[0-9]{3,}$/.test(cleanNum)) {
        out.push({
          id: '__dyn_res_search__',
          group: isEn ? 'Direct Lookup' : 'بحث مباشر',
          title: (isEn ? 'Search reservations for "' : 'البحث في الحجوزات عن "') + cleanNum + '"',
          subtitle: isEn ? 'Jump straight to matching reservation records' : 'الانتقال مباشرة إلى صفحة الحجوزات وتصفية الرقم',
          shortcut: 'Enter',
          actionType: 'search-res',
          payload: cleanNum
        });
      }
      if (/^[0-9]{6,}$/.test(cleanNum)) {
        out.push({
          id: '__dyn_id_lookup__',
          group: isEn ? 'Direct Lookup' : 'بحث مباشر',
          title: (isEn ? 'Customer ID Lookup: ' : 'البحث برقم الهوية: ') + cleanNum,
          subtitle: isEn ? 'Open National ID / Iqama lookup modal' : 'فتح نافذة الاستعلام برقم الهوية والعملاء',
          shortcut: 'ID',
          actionType: 'id-lookup',
          payload: cleanNum
        });
      }
    }

    var scored = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var hay = (
        String(item.title || '') + ' ' +
        String(item.subtitle || '') + ' ' +
        String(item.keywords || '') + ' ' +
        String(item.group || '')
      ).toLowerCase();
      var titleLower = String(item.title || '').toLowerCase();
      var pos = hay.indexOf(q);
      if (pos !== -1) {
        var score = titleLower.indexOf(q) === 0 ? 100 : (titleLower.indexOf(q) !== -1 ? 60 : 25);
        scored.push({ item: item, score: score - pos * 0.01 });
      }
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    for (var j = 0; j < scored.length; j++) {
      out.push(scored[j].item);
    }
    return out;
  }

  function computeKanbanDropUpdate(currentStatus, targetStatus, validStatuses) {
    var cur = String(currentStatus || '').trim();
    var next = String(targetStatus || '').trim();
    var valid = Array.isArray(validStatuses) ? validStatuses : [];
    if (!next || (valid.length > 0 && valid.indexOf(next) === -1)) {
      return { valid: false, changed: false, nextStatus: cur };
    }
    if (cur === next) {
      return { valid: true, changed: false, nextStatus: cur };
    }
    return { valid: true, changed: true, nextStatus: next };
  }

  function buildPdfPageThumbnailsMeta(pageImages, currentPage, lang) {
    var imgs = Array.isArray(pageImages) ? pageImages : [];
    var cur = Math.max(1, Number(currentPage || 1));
    var isEn = lang === 'en';
    return imgs.map(function (src, idx) {
      var pageNum = idx + 1;
      return {
        pageNum: pageNum,
        src: src,
        label: (isEn ? 'Page ' : 'صفحة ') + pageNum,
        isActive: pageNum === cur
      };
    });
  }

  var PDF_BUILTIN_TEMPLATES = [
    {
      id: 'official_exec',
      nameAr: 'التنفيذي الرسمي',
      nameEn: 'Official Executive',
      config: {
        designStyle: 'modern_minimal',
        primaryColor: '#D9232A',
        orientation: 'landscape',
        paperSize: 'a4',
        preset: 'balanced',
        showLogo: true,
        showTitle: true,
        showDateTime: true,
        showFooter: true,
        showPageNumbers: true,
        showKpis: true
      }
    },
    {
      id: 'compact_brief',
      nameAr: 'موجز مضغوط',
      nameEn: 'Compact Brief',
      config: {
        designStyle: 'modern_minimal',
        primaryColor: '#D9232A',
        orientation: 'landscape',
        paperSize: 'a4',
        preset: 'compact',
        targetPages: 1,
        fontSizeScale: 'small',
        showKpis: true
      }
    },
    {
      id: 'archival_portrait',
      nameAr: 'أرشيفي عمودي',
      nameEn: 'Archival Portrait',
      config: {
        designStyle: 'executive_classic',
        primaryColor: '#303030',
        orientation: 'portrait',
        paperSize: 'a4',
        preset: 'comfortable',
        marginPreset: 'wide',
        showLogo: true,
        showFooter: true,
        showPageNumbers: true
      }
    }
  ];

  function clampNumber(val, minVal, maxVal) {
    var n = Number(val);
    if (!Number.isFinite(n)) return minVal;
    return Math.max(minVal, Math.min(maxVal, n));
  }

  function smoothDragVelocity(prevVx, prevVy, deltaX, deltaY, dtMs, smoothingAlpha) {
    var dt = clampNumber(dtMs || 16, 4, 80);
    var normScale = 16 / dt;
    var instVx = clampNumber(Number(deltaX || 0) * normScale, -42, 42);
    var instVy = clampNumber(Number(deltaY || 0) * normScale, -42, 42);
    var alpha = clampNumber(smoothingAlpha !== undefined ? smoothingAlpha : 0.34, 0.08, 0.9);
    var vx = Number(prevVx || 0) * (1 - alpha) + instVx * alpha;
    var vy = Number(prevVy || 0) * (1 - alpha) + instVy * alpha;
    if (Math.abs(vx) < 0.04) vx = 0;
    if (Math.abs(vy) < 0.04) vy = 0;
    return { vx: vx, vy: vy };
  }

  function computeDragTiltPhysics(vx, vy, opts) {
    var o = opts || {};
    var speed = Math.hypot(Number(vx || 0), Number(vy || 0));
    if (o.reducedMotion) {
      return {
        scale: 1.01,
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        shadowX: 0,
        shadowY: 20,
        shadowBlur: 38,
        perspectivePx: 1100,
        tiltCss: 'perspective(1100px) scale(1.01)',
        shadowCss: '0px 20px 38px -10px rgba(29, 26, 28, 0.28), 0 8px 20px -6px rgba(142, 23, 54, 0.18)'
      };
    }

    var baseScale = o.isPickingUp ? 1.045 : 1.034;
    var dynamicScale = clampNumber(baseScale + Math.min(0.014, speed * 0.0006), 1.022, 1.055);
    var rotateY = Number(clampNumber(Number(vx || 0) * 0.65, -12.5, 12.5).toFixed(2));
    var rotateX = Number(clampNumber(-Number(vy || 0) * 0.56, -10.5, 10.5).toFixed(2));
    var restZ = speed < 0.35 ? (o.isEn ? -0.85 : 0.85) : 0;
    var rotateZ = Number(clampNumber(Number(vx || 0) * 0.25 + restZ, -4.8, 4.8).toFixed(2));
    var shadowX = Math.round(clampNumber(-Number(vx || 0) * 1.0, -28, 28));
    var shadowY = Math.round(clampNumber(28 - Number(vy || 0) * 0.58 + Math.min(10, speed * 0.38), 18, 46));
    var shadowBlur = Math.round(clampNumber(48 + speed * 0.7, 44, 70));

    return {
      scale: Number(dynamicScale.toFixed(4)),
      rotateX: rotateX,
      rotateY: rotateY,
      rotateZ: rotateZ,
      shadowX: shadowX,
      shadowY: shadowY,
      shadowBlur: shadowBlur,
      perspectivePx: 1100,
      tiltCss: 'perspective(1100px) rotateX(' + rotateX + 'deg) rotateY(' + rotateY + 'deg) rotateZ(' + rotateZ + 'deg) scale(' + Number(dynamicScale.toFixed(4)) + ')',
      shadowCss: shadowX + 'px ' + shadowY + 'px ' + shadowBlur + 'px -12px rgba(29, 26, 28, 0.32), ' +
        Math.round(shadowX * 0.45) + 'px ' + Math.round(shadowY * 0.52) + 'px 24px -8px rgba(142, 23, 54, 0.22)'
    };
  }

  function computeFlipDeltas(beforeRects, afterRects) {
    var before = beforeRects || {};
    var after = afterRects || {};
    var deltas = {};
    Object.keys(after).forEach(function (id) {
      var b = before[id];
      var a = after[id];
      if (!b || !a) return;
      var dx = Math.round((Number(b.left || 0) - Number(a.left || 0)) * 10) / 10;
      var dy = Math.round((Number(b.top || 0) - Number(a.top || 0)) * 10) / 10;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        deltas[id] = { dx: dx, dy: dy };
      }
    });
    return deltas;
  }

  var SIDEBAR_INTELLIGENCE_ITEMS = [
    {
      id: 'intel_cmd_palette',
      actionType: 'command-palette',
      available: true,
      labelAr: 'لوحة الأوامر السريعة',
      labelEn: 'Quick Command',
      badgeAr: 'Ctrl+K',
      badgeEn: 'Ctrl+K'
    },
    {
      id: 'intel_expiry_radar',
      actionType: 'expiry-radar',
      available: true,
      labelAr: 'رادار انتهاء 24 ساعة',
      labelEn: '24h Expiry Radar',
      badgeAr: 'مباشر',
      badgeEn: 'Live'
    },
    {
      id: 'intel_id_lookup',
      actionType: 'id-lookup',
      available: true,
      permAction: 'act_customer_id_lookup',
      labelAr: 'الاستعلام برقم الهوية',
      labelEn: 'ID Lookup',
      badgeAr: 'فوري',
      badgeEn: 'Fast'
    }
  ];

  return {
    EXCEL_PRESETS: EXCEL_PRESETS,
    PDF_BUILTIN_TEMPLATES: PDF_BUILTIN_TEMPLATES,
    SIDEBAR_INTELLIGENCE_ITEMS: SIDEBAR_INTELLIGENCE_ITEMS,
    hexToArgb: hexToArgb,
    getPresetById: getPresetById,
    createDefaultExcelDesignerConfig: createDefaultExcelDesignerConfig,
    applyExcelPreset: applyExcelPreset,
    createUndoHistory: createUndoHistory,
    reorderColumns: reorderColumns,
    moveColumnByStep: moveColumnByStep,
    normalizeSavedTemplates: normalizeSavedTemplates,
    upsertSavedTemplate: upsertSavedTemplate,
    deleteSavedTemplate: deleteSavedTemplate,
    filterCommandItems: filterCommandItems,
    computeKanbanDropUpdate: computeKanbanDropUpdate,
    buildPdfPageThumbnailsMeta: buildPdfPageThumbnailsMeta,
    smoothDragVelocity: smoothDragVelocity,
    computeDragTiltPhysics: computeDragTiltPhysics,
    computeFlipDeltas: computeFlipDeltas
  };
}));
