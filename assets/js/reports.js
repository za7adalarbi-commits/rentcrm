/**
 * RENTAL GATE CRM — Advanced Reports, Compressed Excel (SheetJS) & Lightweight Arabic RTL PDF (jsPDF + Canvas)
 */
(function (root) {
  'use strict';

  var cachedLogoImagePromise = null;
  var cachedDownsampledLogos = {};
  var activeReportChartInstances = [];

  function escAttr(val) {
    return String(val === null || val === undefined ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function destroyCharts() {
    activeReportChartInstances.forEach(function (ch) {
      try { if (ch && typeof ch.destroy === 'function') ch.destroy(); } catch (_e) {}
    });
    activeReportChartInstances = [];
  }

  function loadRawLogoImage() {
    if (cachedLogoImagePromise) return cachedLogoImagePromise;
    cachedLogoImagePromise = new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = (root.RGCrmCore && root.RGCrmCore.resolveAssetUrl)
        ? root.RGCrmCore.resolveAssetUrl('assets/images/logo.png', root.__RG_BASE_URL__)
        : './assets/images/logo.png';
    });
    return cachedLogoImagePromise;
  }

  async function loadLogoImage(targetPx) {
    var img = await loadRawLogoImage();
    if (!img) return null;
    var size = Math.max(48, Math.min(256, Math.round(Number(targetPx || 96))));
    if (cachedDownsampledLogos[size]) return cachedDownsampledLogos[size];
    try {
      var c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      var ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, size, size);
      cachedDownsampledLogos[size] = c;
      return c;
    } catch (_e) {
      return img;
    }
  }

  function yieldMainThread() {
    return new Promise(function (resolve) {
      setTimeout(resolve, 0);
    });
  }

  function throwIfAborted(signal) {
    if (signal && signal.aborted) {
      var err = new Error('PDF generation cancelled');
      err.name = 'AbortError';
      throw err;
    }
  }

  async function ensureXlsxLoaded() {
    if (root.XLSX) return;
    if (root.RGLoadVendorScript) {
      await root.RGLoadVendorScript('assets/vendor/xlsx.full.min.js');
    }
    if (!root.XLSX) {
      throw new Error('مكتبة SheetJS غير محملة.');
    }
  }

  async function readExcelWorkbookRows(file) {
    if (!file) throw new Error('لم يتم اختيار ملف Excel.');
    await ensureXlsxLoaded();
    var buf = await file.arrayBuffer();
    var wb = root.XLSX.read(buf, { type: 'array', cellDates: false });
    var firstSheet = wb && Array.isArray(wb.SheetNames) && wb.SheetNames.length ? wb.SheetNames[0] : '';
    if (!firstSheet || !wb.Sheets || !wb.Sheets[firstSheet]) {
      throw new Error('ملف Excel لا يحتوي على أي أوراق عمل صالحة.');
    }
    var rows = root.XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { defval: '', raw: true });
    return {
      sheetName: firstSheet,
      sheetNames: wb.SheetNames.slice(),
      rows: Array.isArray(rows) ? rows : []
    };
  }

  async function ensureJsPdfLoaded() {
    if (root.jspdf && root.jspdf.jsPDF) return;
    if (root.RGLoadVendorScript) {
      await root.RGLoadVendorScript('assets/vendor/jspdf.umd.min.js');
    }
    if (!root.jspdf || !root.jspdf.jsPDF) {
      throw new Error('مكتبة jsPDF غير محملة.');
    }
  }

  function captureChartForPdf(canvasEl, title, opts) {
    if (!canvasEl) return null;
    var capOpts = opts || {};
    var quality = Math.max(0.45, Math.min(0.95, Number(capOpts.quality || 0.85)));
    var maxW = Math.max(360, Number(capOpts.maxWidth || 960));
    var chartInst = (root.Chart && typeof root.Chart.getChart === 'function')
      ? root.Chart.getChart(canvasEl)
      : null;

    var restoredState = [];
    if (chartInst && chartInst.options) {
      try {
        if (typeof chartInst.stop === 'function') {
          chartInst.stop();
        }
        chartInst._rgPdfLightMode = true;
        var optsObj = chartInst.options;
        if (optsObj.plugins && optsObj.plugins.legend && optsObj.plugins.legend.labels) {
          restoredState.push({ target: optsObj.plugins.legend.labels, key: 'color', val: optsObj.plugins.legend.labels.color });
          optsObj.plugins.legend.labels.color = '#1e293b';
        }
        if (optsObj.scales) {
          Object.keys(optsObj.scales).forEach(function (sk) {
            var sc = optsObj.scales[sk];
            if (sc && sc.ticks) {
              restoredState.push({ target: sc.ticks, key: 'color', val: sc.ticks.color });
              sc.ticks.color = '#1e293b';
            }
            if (sc && sc.grid) {
              restoredState.push({ target: sc.grid, key: 'color', val: sc.grid.color });
              sc.grid.color = 'rgba(15, 23, 42, 0.1)';
            }
          });
        }
        chartInst.update('none');
      } catch (e) {}
    }

    var outDataUrl = '';
    try {
      var srcW = Math.max(1, canvasEl.width || 600);
      var srcH = Math.max(1, canvasEl.height || 300);
      var ratio = srcW > maxW ? (maxW / srcW) : 1;
      var off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(srcW * ratio));
      off.height = Math.max(1, Math.round(srcH * ratio));
      var octx = off.getContext('2d');
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, off.width, off.height);
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(canvasEl, 0, 0, off.width, off.height);
      outDataUrl = off.toDataURL('image/jpeg', quality);
    } catch (err) {
      outDataUrl = '';
    } finally {
      if (chartInst) {
        try {
          chartInst._rgPdfLightMode = false;
          restoredState.forEach(function (entry) {
            entry.target[entry.key] = entry.val;
          });
          chartInst.update('none');
        } catch (e2) {}
      }
    }

    return outDataUrl ? { title: title || '', dataUrl: outDataUrl } : null;
  }

  async function exportExcelWorkbook(sheetsConfig, filename, options) {
    var opts = Object.assign({}, options || {});
    var openInStudio = Boolean(opts.openStudio || root.__RG_NEXT_EXCEL_AS_STUDIO);
    root.__RG_NEXT_EXCEL_AS_STUDIO = false;
    if (!opts.lang) {
      opts.lang = document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar';
    }
    if (!opts.timeFormat && root.RGApp && typeof root.RGApp.getTimeFormat === 'function') {
      opts.timeFormat = root.RGApp.getTimeFormat();
    }
    if (openInStudio && root.RGExcelDesigner && typeof root.RGExcelDesigner.openStudio === 'function') {
      return root.RGExcelDesigner.openStudio(sheetsConfig, filename, opts);
    }
    if (root.RGExcelDesigner && typeof root.RGExcelDesigner.exportWorkbook === 'function') {
      return root.RGExcelDesigner.exportWorkbook(sheetsConfig, filename, opts);
    }
    await ensureXlsxLoaded();
    var core = root.RGCrmCore;
    var normalizedSheets = (core && core.buildCompressedExcelSheets)
      ? core.buildCompressedExcelSheets(sheetsConfig, opts)
      : (sheetsConfig || []);

    var wb = root.XLSX.utils.book_new();
    normalizedSheets.forEach(function (cfg, sIdx) {
      var aoa = null;
      var headers = cfg.headers || [];
      var rows = cfg.rows || [];
      if (Array.isArray(cfg.preformattedAoa) && cfg.preformattedAoa.length > 0) {
        aoa = cfg.preformattedAoa;
      } else {
        aoa = [headers.map(function (h) { return h.label || h.key || ''; })];
        rows.forEach(function (r) {
          aoa.push(headers.map(function (h) {
            if (core && core.formatReportCellValue) {
              var xlTf = (root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h';
              return core.formatReportCellValue(h, r, 'ar', { keepNumber: true, emptyFallback: '', timeFormat: xlTf });
            }
            var v = typeof h.value === 'function' ? h.value(r) : r[h.key];
            if (Array.isArray(v)) return v.join('، ');
            return v !== undefined && v !== null ? v : '';
          }));
        });
      }

      var ws = root.XLSX.utils.aoa_to_sheet(aoa);
      var maxCols = 0;
      aoa.forEach(function (r) { if (r.length > maxCols) maxCols = r.length; });

      var colWidths = [];
      for (var c = 0; c < maxCols; c++) {
        var maxLen = 10;
        var sampleLimit = Math.min(aoa.length, 60);
        for (var r = 0; r < sampleLimit; r++) {
          var cellVal = aoa[r][c];
          if (cellVal !== undefined && cellVal !== null) {
            var len = String(cellVal).length;
            if (len > maxLen) maxLen = len;
          }
        }
        colWidths.push({ wch: Math.max(12, Math.min(44, maxLen + 4)) });
      }
      if (colWidths.length) ws['!cols'] = colWidths;

      if (aoa.length > 1 && maxCols > 0 && !(opts.compressEnabled && aoa[0] && String(aoa[0][0] || '').indexOf('---') === 0)) {
        var lastCol = root.XLSX.utils.encode_col(Math.max(0, maxCols - 1));
        ws['!autofilter'] = { ref: 'A1:' + lastCol + aoa.length };
      }
      ws['!views'] = [{ state: 'frozen', ySplit: 1, rightToLeft: true }];

      var sheetTitle = String(cfg.name || ('Report_' + (sIdx + 1))).replace(/[\\/?*\[\]:]/g, '-').substring(0, 31) || ('Sheet_' + (sIdx + 1));
      var uniqueTitle = sheetTitle;
      var suffix = 2;
      while (wb.SheetNames.indexOf(uniqueTitle) !== -1) {
        var tail = '_' + suffix++;
        uniqueTitle = sheetTitle.substring(0, 31 - tail.length) + tail;
      }
      root.XLSX.utils.book_append_sheet(wb, ws, uniqueTitle);
    });

    root.XLSX.writeFile(wb, filename || 'rental-gate-report.xlsx', { compression: true });
    return {
      sheetCount: wb.SheetNames.length,
      sheetNames: wb.SheetNames.slice(),
      compressed: Boolean(opts.compressEnabled)
    };
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLinesOrOpts) {
    var opts = (maxLinesOrOpts && typeof maxLinesOrOpts === 'object')
      ? maxLinesOrOpts
      : { maxLines: Number(maxLinesOrOpts || 0), preserveLineBreaks: false };
    var core = root.RGCrmCore;
    if (core && typeof core.wrapTextPreservingNewlines === 'function') {
      return core.wrapTextPreservingNewlines(function (str) {
        return ctx.measureText(str).width;
      }, text, maxWidth, opts);
    }
    var raw = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!raw) return ['-'];
    if (maxWidth <= 20 || ctx.measureText(raw).width <= maxWidth) return [raw];
    var maxLines = (!opts.unclipped && opts.maxLines) ? Number(opts.maxLines) : 0;
    var words = raw.split(' ');
    var lines = [];
    var current = '';
    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var candidate = current ? (current + ' ' + word) : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = '';
          if (maxLines && lines.length >= maxLines) break;
        }
        current = word;
      }
    }
    if (current && (!maxLines || lines.length < maxLines)) lines.push(current);
    return lines.length ? lines : ['-'];
  }

  function drawSmartLine(ctx, text, x, y, maxWidth, defaultRtl, alignMode) {
    var core = root.RGCrmCore;
    var raw = String(text === undefined || text === null ? '' : text);
    var pureLtr = core && core.isPureLtrText ? core.isPureLtrText(raw) : false;
    var formatted = (!pureLtr && defaultRtl && core && core.formatBidiPdfText)
      ? core.formatBidiPdfText(raw)
      : raw;

    ctx.save();
    if (pureLtr) {
      ctx.direction = 'ltr';
      ctx.textAlign = alignMode || (defaultRtl ? 'right' : 'left');
    } else {
      ctx.direction = defaultRtl ? 'rtl' : 'ltr';
      ctx.textAlign = alignMode || (defaultRtl ? 'right' : 'left');
    }
    ctx.fillText(formatted, x, y, maxWidth > 0 ? maxWidth : undefined);
    ctx.restore();
  }

  function buildPdfFontStack(fontFamily) {
    var f = String(fontFamily || 'IBM Plex Sans Arabic');
    if (f === 'Cairo') return '"Cairo", "IBM Plex Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif';
    if (f === 'Tajawal') return '"Tajawal", "IBM Plex Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif';
    if (f === 'Tahoma') return 'Tahoma, "IBM Plex Sans Arabic", "Segoe UI", Arial, sans-serif';
    return '"IBM Plex Sans Arabic", "Cairo", "Plus Jakarta Sans", "Segoe UI", Tahoma, Arial, sans-serif';
  }

  async function ensurePdfFontReady(fontFamily, sampleText) {
    if (!fontFamily || fontFamily === 'Tahoma') return;
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.load !== 'function') return;
    try {
      await Promise.race([
        Promise.all([
          document.fonts.load('400 14px "' + fontFamily + '"', sampleText || 'تقرير RENTAL GATE'),
          document.fonts.load('700 16px "' + fontFamily + '"', sampleText || 'تقرير RENTAL GATE')
        ]),
        new Promise(function (resolve) { setTimeout(resolve, 350); })
      ]);
    } catch (_e) {}
  }

  function isNoteSummaryEntry(item) {
    if (!item) return false;
    if (item.isNote) return true;
    var lbl = String(item.label || '');
    return /ملاحظ|note|comment/i.test(lbl);
  }

  function isNoteExtraSection(sec) {
    if (!sec) return false;
    if (sec.isNotes) return true;
    var title = String(sec.title || '');
    return /ملاحظ|notes/i.test(title);
  }

  function isLongWrappedColumn(col) {
    if (!col || !col.key) return false;
    return /^(notes|lastUpdateText|description|rejectionReason|cancellationReason|driverNotes|action)$/i.test(String(col.key));
  }

  async function exportArabicPdfDocument(options) {
    var signal = options && options.signal;
    throwIfAborted(signal);
    await ensureJsPdfLoaded();
    throwIfAborted(signal);

    var core = root.RGCrmCore;
    var adv = (core && core.resolveAdvancedPdfSettings)
      ? core.resolveAdvancedPdfSettings(options)
      : Object.assign({
          targetPages: 3,
          preset: 'balanced',
          optimizeFileSize: true,
          quality: 'balanced',
          paperSize: 'a4',
          orientation: 'landscape',
          marginPreset: 'normal',
          customMargins: { top: 10, right: 10, bottom: 10, left: 10 },
          designStyle: 'modern_minimal',
          primaryColor: '#D9232A',
          fontSizeScale: 'medium',
          fontFamily: 'IBM Plex Sans Arabic',
          showLogo: true,
          showTitle: true,
          showDateTime: true,
          showFooter: true,
          showPageNumbers: true,
          showKpis: true,
          showTableHeaders: true,
          repeatTableHeader: true,
          autoColumnWidths: true,
          columnWidths: {},
          selectedColumns: null,
          columnOrder: null,
          showNotes: true,
          notesFullUnclipped: true,
          notesPreserveLineBreaks: true,
          notesFontSize: 'medium'
        }, options || {});

    var isRtl = options.dir !== 'ltr';
    var lang = options.lang || (isRtl ? 'ar' : 'en');
    var title = options.title || (lang === 'en' ? 'RENTAL GATE CRM Report' : 'تقرير RENTAL GATE CRM');
    var exporterName = options.exporterName || '';
    var summaryItems = Array.isArray(options.summaryItems) ? options.summaryItems : [];
    var columns = Array.isArray(options.columns) ? options.columns : [];
    var rows = Array.isArray(options.rows) ? options.rows : [];
    var rawExtraSections = Array.isArray(options.extraSections) ? options.extraSections : [];
    var chartImages = Array.isArray(options.chartImages) ? options.chartImages : [];
    var tables = Array.isArray(options.tables) ? options.tables : [];

    var extraSections = adv.showNotes
      ? rawExtraSections
      : rawExtraSections.filter(function (sec) { return !isNoteExtraSection(sec); });

    var kpiItems = [];
    var wideItems = [];
    summaryItems.forEach(function (it) {
      var valStr = String(it && it.value !== undefined && it.value !== null ? it.value : '-');
      var isNoteItem = isNoteSummaryEntry(it);
      if (isNoteItem && !adv.showNotes) return;
      if (isNoteItem || valStr.indexOf('\n') !== -1 || valStr.length > 26 || String(it.label || '').length > 26) {
        wideItems.push({ label: String(it.label || ''), value: valStr, isNote: isNoteItem });
      } else if (adv.showKpis) {
        kpiItems.push({ label: String(it.label || ''), value: valStr });
      }
    });

    var extraLinesTotal = extraSections.reduce(function (acc, sec) {
      return acc + (Array.isArray(sec && sec.lines) ? sec.lines.length : 0);
    }, 0);
    var validCharts = chartImages.filter(function (c) { return c && c.dataUrl; });

    function resolveEffectiveTableCols(tblCols) {
      var list = Array.isArray(tblCols) ? tblCols.slice() : [];
      if (!list.length) return [];
      var hasSelMatch = Array.isArray(adv.selectedColumns) && adv.selectedColumns.some(function (k) {
        return list.some(function (c) { return c && c.key === k; });
      });
      var selKeys = hasSelMatch ? adv.selectedColumns : null;
      var widthMap = adv.autoColumnWidths ? null : adv.columnWidths;
      if (core && typeof core.applyPdfColumnSelectionAndOrder === 'function') {
        return core.applyPdfColumnSelectionAndOrder(list, selKeys, adv.columnOrder, widthMap);
      }
      return list;
    }

    var effectiveMainCols = resolveEffectiveTableCols(columns);
    var effectiveTables = tables.map(function (tb) {
      return Object.assign({}, tb, {
        columns: resolveEffectiveTableCols(tb && tb.columns)
      });
    });

    var totalTableRows = rows.length + effectiveTables.reduce(function (acc, tb) {
      return acc + (Array.isArray(tb && tb.rows) ? tb.rows.length : 0);
    }, 0);
    var maxTableCols = effectiveTables.reduce(function (acc, tb) {
      var len = Array.isArray(tb && tb.columns) ? tb.columns.length : 0;
      return Math.max(acc, len);
    }, effectiveMainCols.length);

    var plan = (core && core.computePdfLayoutPlan)
      ? core.computePdfLayoutPlan(Object.assign({}, adv, {
          lang: lang,
          rowCount: totalTableRows,
          columnCount: maxTableCols,
          kpiCount: kpiItems.length,
          wideSummaryCount: wideItems.length,
          extraSectionsCount: extraSections.length + effectiveTables.length,
          extraLinesCount: extraLinesTotal,
          chartCount: validCharts.length
        }))
      : {
          targetPages: 3,
          preset: 'balanced',
          optimizeFileSize: true,
          quality: 'balanced',
          paperSize: adv.paperSize || 'a4',
          orientation: adv.orientation || 'landscape',
          marginPt: 28,
          marginsPt: { top: 28, right: 28, bottom: 28, left: 28 },
          headerH: 68,
          contHeaderH: 38,
          headerGap: 14,
          footerReserve: 36,
          baseFont: 9.3,
          headerFont: 9.5,
          cellPadX: 6,
          cellPadY: 5.5,
          cellLineH: 14,
          kpiH: 46,
          kpiGap: 10,
          kpiPerRow: 4,
          sectionGap: 12,
          extraLineH: 14.5,
          extraBlockPad: 6,
          chartH: 160,
          chartGap: 12,
          chartCols: validCharts.length > 1 ? 2 : 1,
          maxCellLines: 3,
          maxRowsPerPage: 0,
          maxExtraPerPage: 0,
          breakBeforeExtra: false,
          breakBeforeCharts: false,
          renderScale: 1.45,
          jpegQuality: 0.76,
          imageCompression: 'MEDIUM',
          stripMetadata: true,
          compressStreams: true,
          downsampleLogoPx: 96,
          readabilityWarning: false,
          warningMessage: ''
        };

    var paperSize = plan.paperSize;
    var orientation = plan.orientation;
    var isPortrait = orientation === 'portrait';
    var doc = new root.jspdf.jsPDF({
      orientation: orientation,
      unit: 'mm',
      format: paperSize,
      compress: plan.compressStreams !== false
    });
    if (!plan.stripMetadata && typeof doc.setProperties === 'function') {
      doc.setProperties({
        title: title,
        subject: 'Rental Gate CRM Export',
        creator: 'RENTAL GATE CRM'
      });
    }

    var pageWmm = doc.internal.pageSize.getWidth();
    var pageHmm = doc.internal.pageSize.getHeight();
    var scale = plan.renderScale || 1.45;
    var cw = Math.round(pageWmm * 3.78 * scale);
    var ch = Math.round(pageHmm * 3.78 * scale);

    var mPts = plan.marginsPt || { top: plan.marginPt, right: plan.marginPt, bottom: plan.marginPt, left: plan.marginPt };
    var padTop = Math.round(Number(mPts.top || plan.marginPt || 28) * scale);
    var padRight = Math.round(Number(mPts.right || plan.marginPt || 28) * scale);
    var padBottom = Math.round(Number(mPts.bottom || plan.marginPt || 28) * scale);
    var padLeft = Math.round(Number(mPts.left || plan.marginPt || 28) * scale);
    var contentX = padLeft;
    var contentRightX = cw - padRight;
    var contentW = Math.max(120, contentRightX - contentX);
    var footerReserve = (adv.showFooter || adv.showPageNumbers)
      ? Math.max(Math.round(plan.footerReserve * scale), padBottom + Math.round(18 * scale))
      : padBottom;

    // Web God Brand Tokens
    var brandRed = adv.primaryColor || '#D9232A';
    var brandDark = '#303030';
    var brandSurface = '#F7F7F8';
    var brandBorder = '#E4E4E7';
    var brandText = '#1F2937';
    var brandMuted = '#52525B';
    var isMinimalTheme = adv.designStyle !== 'executive_classic';

    var fontStack = buildPdfFontStack(adv.fontFamily);
    await ensurePdfFontReady(adv.fontFamily, title);
    var logoImg = adv.showLogo ? await loadLogoImage(plan.downsampleLogoPx || 96) : null;
    throwIfAborted(signal);

    var activePdfTf = options.timeFormat || ((root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h');
    var nowFormatted = (core && core.formatDateTimePreference)
      ? core.formatDateTimePreference(new Date().toISOString(), activePdfTf, lang)
      : ((core && core.formatDisplayDateTime)
          ? core.formatDisplayDateTime(new Date().toISOString())
          : new Date().toISOString().substring(0, 16).replace('T', ' '));
    var dateLabelText = (isRtl ? 'تاريخ الإصدار: ' : 'Issued: ') + nowFormatted;
    var exporterLabelText = exporterName ? ((isRtl ? 'المُصدِر: ' : 'Prepared by: ') + exporterName) : '';
    var metaText = dateLabelText + (exporterLabelText ? ('  |  ' + exporterLabelText) : '');

    var pages = [];
    function newPage() {
      var canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.direction = isRtl ? 'rtl' : 'ltr';
      ctx.textBaseline = 'alphabetic';
      pages.push({ canvas: canvas, ctx: ctx, y: padTop });
      return pages[pages.length - 1];
    }

    function drawHeader(p, isContinuation) {
      var ctx = p.ctx;
      var hasVisibleHeader = Boolean((adv.showLogo && logoImg) || adv.showTitle || adv.showDateTime);
      var topStripeH = Math.max(3, Math.round(3.5 * scale));

      if (!hasVisibleHeader) {
        ctx.fillStyle = brandRed;
        ctx.fillRect(0, 0, cw, topStripeH);
        p.y = padTop + Math.round(4 * scale);
        return;
      }

      var useCompactCont = Boolean(isContinuation);
      if (useCompactCont) {
        if (!adv.showTitle) {
          ctx.fillStyle = brandRed;
          ctx.fillRect(0, 0, cw, topStripeH);
          p.y = padTop + Math.round(4 * scale);
          return;
        }
        var contH = padTop + Math.round(28 * scale);
        if (isMinimalTheme) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, contH);
          ctx.fillStyle = brandRed;
          ctx.fillRect(0, 0, cw, topStripeH);
          ctx.strokeStyle = brandBorder;
          ctx.lineWidth = Math.max(1, scale);
          ctx.beginPath();
          ctx.moveTo(contentX, contH);
          ctx.lineTo(contentRightX, contH);
          ctx.stroke();
          ctx.fillStyle = brandDark;
        } else {
          ctx.fillStyle = brandDark;
          ctx.fillRect(0, 0, cw, contH);
          ctx.fillStyle = brandRed;
          ctx.fillRect(0, 0, cw, topStripeH);
          ctx.fillStyle = '#ffffff';
        }
        var contFontSz = Math.round(Math.max(10, plan.baseFont * 1.12) * scale);
        ctx.font = 'bold ' + contFontSz + 'px ' + fontStack;
        drawSmartLine(ctx, title, isRtl ? contentRightX : contentX, padTop + Math.round(18 * scale), contentW, isRtl);
        p.y = contH + Math.round(Math.max(8, plan.headerGap * 0.72) * scale);
        return;
      }

      // First Page Header — Distinct Portrait (vertical stack) vs Landscape (horizontal split)
      var logoBoxSz = (adv.showLogo && logoImg)
        ? Math.round((isPortrait ? 40 : 44) * scale)
        : 0;
      var logoPadGap = logoBoxSz > 0 ? Math.round(12 * scale) : 0;
      var titleSz = Math.round(Math.min(18.5, Math.max(12.5, plan.baseFont * (isPortrait ? 1.55 : 1.65))) * scale);
      var metaSz = Math.round(Math.min(11.0, Math.max(8.8, plan.baseFont * 0.96)) * scale);

      var bandInnerH;
      if (isPortrait) {
        bandInnerH = Math.round((adv.showDateTime ? 64 : 50) * scale);
        if (logoBoxSz + Math.round(8 * scale) > bandInnerH) bandInnerH = logoBoxSz + Math.round(12 * scale);
      } else {
        bandInnerH = Math.round(Math.max(54, logoBoxSz + 14 * scale));
      }

      var headerBottomY = padTop + bandInnerH;

      if (isMinimalTheme) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, headerBottomY);
        ctx.fillStyle = brandRed;
        ctx.fillRect(0, 0, cw, topStripeH);
        // Subtle vertical brand accent beside header content
        var pillarW = Math.max(3, Math.round(3.5 * scale));
        ctx.fillRect(isRtl ? contentRightX - pillarW : contentX, padTop + Math.round(6 * scale), pillarW, bandInnerH - Math.round(14 * scale));

        ctx.strokeStyle = brandBorder;
        ctx.lineWidth = Math.max(1, 1.1 * scale);
        ctx.beginPath();
        ctx.moveTo(contentX, headerBottomY);
        ctx.lineTo(contentRightX, headerBottomY);
        ctx.stroke();
      } else {
        ctx.fillStyle = brandDark;
        ctx.fillRect(0, 0, cw, headerBottomY);
        ctx.fillStyle = brandRed;
        ctx.fillRect(0, 0, cw, topStripeH);
      }

      var startInset = isMinimalTheme ? Math.round(10 * scale) : 0;
      if (logoBoxSz > 0 && logoImg) {
        var lx = isRtl ? (contentRightX - startInset - logoBoxSz) : (contentX + startInset);
        var ly = padTop + Math.round((bandInnerH - logoBoxSz) / 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(lx - 2 * scale, ly - 2 * scale, logoBoxSz + 4 * scale, logoBoxSz + 4 * scale);
        if (isMinimalTheme) {
          ctx.strokeStyle = brandBorder;
          ctx.lineWidth = Math.max(1, scale);
          ctx.strokeRect(lx - 2 * scale, ly - 2 * scale, logoBoxSz + 4 * scale, logoBoxSz + 4 * scale);
        }
        ctx.drawImage(logoImg, lx, ly, logoBoxSz, logoBoxSz);
      }

      var textAnchorStart = isRtl
        ? (contentRightX - startInset - logoBoxSz - logoPadGap)
        : (contentX + startInset + logoBoxSz + logoPadGap);

      if (isPortrait) {
        var availPortraitW = Math.max(80, contentW - startInset - logoBoxSz - logoPadGap);
        if (adv.showTitle) {
          ctx.fillStyle = isMinimalTheme ? brandDark : '#ffffff';
          ctx.font = 'bold ' + titleSz + 'px ' + fontStack;
          var ty = padTop + Math.round((adv.showDateTime ? 26 : 34) * scale);
          drawSmartLine(ctx, title, textAnchorStart, ty, availPortraitW, isRtl);
        }
        if (adv.showDateTime) {
          ctx.fillStyle = isMinimalTheme ? brandMuted : '#d4d6d8';
          ctx.font = metaSz + 'px ' + fontStack;
          var my = padTop + Math.round((adv.showTitle ? 48 : 34) * scale);
          drawSmartLine(ctx, metaText, textAnchorStart, my, availPortraitW, isRtl);
        }
      } else {
        // Landscape split header: Title on start side, Date/Exporter cleanly stacked on end side
        var metaSideW = adv.showDateTime ? Math.round(contentW * 0.34) : 0;
        var titleSideW = Math.max(120, contentW - startInset - logoBoxSz - logoPadGap - metaSideW - Math.round(16 * scale));
        if (adv.showTitle) {
          ctx.fillStyle = isMinimalTheme ? brandDark : '#ffffff';
          ctx.font = 'bold ' + titleSz + 'px ' + fontStack;
          drawSmartLine(ctx, title, textAnchorStart, padTop + Math.round(bandInnerH * 0.56), titleSideW, isRtl);
        }
        if (adv.showDateTime) {
          var endAnchorX = isRtl ? contentX : contentRightX;
          var endAlign = isRtl ? 'left' : 'right';
          ctx.fillStyle = isMinimalTheme ? brandMuted : '#d4d6d8';
          ctx.font = metaSz + 'px ' + fontStack;
          drawSmartLine(ctx, dateLabelText, endAnchorX, padTop + Math.round(bandInnerH * (exporterLabelText ? 0.40 : 0.56)), metaSideW, isRtl, endAlign);
          if (exporterLabelText) {
            ctx.fillStyle = isMinimalTheme ? brandDark : '#f4f4f5';
            ctx.font = 'bold ' + metaSz + 'px ' + fontStack;
            drawSmartLine(ctx, exporterLabelText, endAnchorX, padTop + Math.round(bandInnerH * 0.72), metaSideW, isRtl, endAlign);
          }
        }
      }

      p.y = headerBottomY + Math.round(plan.headerGap * scale);
    }

    function ensureSpace(p, neededHeight) {
      if (p.y + neededHeight > ch - footerReserve) {
        var next = newPage();
        drawHeader(next, true);
        return next;
      }
      return p;
    }

    var page = newPage();
    drawHeader(page, false);

    // 1. Summary Section: KPI strip + multi-page unclipped Note / Wide summary cards
    if (kpiItems.length > 0) {
      var gap = Math.round(plan.kpiGap * scale);
      var perRow = Math.min(plan.kpiPerRow || (isPortrait ? 3 : 4), kpiItems.length);
      var rowCount = Math.ceil(kpiItems.length / perRow);
      var idx = 0;
      var kpiLabelSz = Math.round(Math.max(8.0, Math.min(10.5, plan.baseFont * 0.94)) * scale);
      var kpiValSz = Math.round(Math.max(10.5, Math.min(15.0, plan.baseFont * 1.3)) * scale);
      for (var r = 0; r < rowCount; r++) {
        var colsInRow = Math.min(perRow, kpiItems.length - idx);
        var cardH = Math.round(plan.kpiH * scale);
        page = ensureSpace(page, cardH + gap);
        var cardW = (contentW - (colsInRow - 1) * gap) / colsInRow;
        for (var c = 0; c < colsInRow; c++) {
          var item = kpiItems[idx++];
          var bx = isRtl
            ? contentRightX - (c + 1) * cardW - c * gap
            : contentX + c * (cardW + gap);
          page.ctx.save();
          page.ctx.fillStyle = brandSurface;
          page.ctx.strokeStyle = brandBorder;
          page.ctx.lineWidth = Math.max(1, scale);
          page.ctx.fillRect(bx, page.y, cardW, cardH);
          page.ctx.strokeRect(bx, page.y, cardW, cardH);

          // Web God crisp accent strip
          var accentW = Math.max(2.5, Math.round(3 * scale));
          page.ctx.fillStyle = brandRed;
          if (isPortrait) {
            page.ctx.fillRect(isRtl ? (bx + cardW - accentW) : bx, page.y, accentW, cardH);
          } else {
            page.ctx.fillRect(bx, page.y, cardW, Math.max(2, Math.round(2.5 * scale)));
          }

          page.ctx.beginPath();
          page.ctx.rect(bx + 4 * scale, page.y + 2 * scale, cardW - 8 * scale, cardH - 4 * scale);
          page.ctx.clip();

          var anchorX = isRtl ? bx + cardW - Math.round(11 * scale) : bx + Math.round(11 * scale);
          var innerW = cardW - Math.round(20 * scale);
          page.ctx.fillStyle = brandMuted;
          page.ctx.font = kpiLabelSz + 'px ' + fontStack;
          drawSmartLine(page.ctx, item.label, anchorX, page.y + Math.round(cardH * 0.38), innerW, isRtl);

          page.ctx.fillStyle = brandDark;
          page.ctx.font = 'bold ' + kpiValSz + 'px ' + fontStack;
          drawSmartLine(page.ctx, item.value, anchorX, page.y + Math.round(cardH * 0.78), innerW, isRtl);
          page.ctx.restore();
        }
        page.y += cardH + gap;
      }
    }

    if (wideItems.length > 0) {
      var wideGap = Math.round(plan.kpiGap * scale);
      var noteMult = adv.notesFontSize === 'small' ? 0.9 : (adv.notesFontSize === 'large' ? 1.18 : 1.02);
      var wideFontSz = Math.round(Math.max(8.2, plan.baseFont * noteMult) * scale);
      var wideLabelSz = Math.round(Math.max(7.6, plan.baseFont * 0.92) * scale);
      var wideLineH = Math.round(plan.extraLineH * noteMult * scale);

      for (var wi = 0; wi < wideItems.length; wi++) {
        var it = wideItems[wi];
        page.ctx.font = wideFontSz + 'px ' + fontStack;
        var valLines = wrapCanvasText(page.ctx, it.value, contentW - Math.round(24 * scale), {
          unclipped: adv.notesFullUnclipped,
          preserveLineBreaks: adv.notesPreserveLineBreaks,
          maxLines: adv.notesFullUnclipped ? 0 : (plan.maxCellLines + 2)
        });

        var lineOffset = 0;
        var chunkIndex = 0;
        while (lineOffset < valLines.length) {
          var headerPad = Math.round(24 * scale);
          var tailPad = Math.round(8 * scale);
          var availH = (ch - footerReserve) - page.y;
          var minNeeded = headerPad + wideLineH + tailPad;
          if (availH < minNeeded) {
            page = newPage();
            drawHeader(page, true);
            availH = (ch - footerReserve) - page.y;
          }
          var maxFitLines = Math.max(1, Math.floor((availH - headerPad - tailPad) / Math.max(1, wideLineH)));
          var chunk = valLines.slice(lineOffset, lineOffset + maxFitLines);
          lineOffset += chunk.length;
          var boxH = headerPad + chunk.length * wideLineH + tailPad;
          var lblText = chunkIndex === 0
            ? it.label
            : (it.label + (isRtl ? ' (يتبع)' : ' (cont.)'));

          page.ctx.save();
          page.ctx.fillStyle = brandSurface;
          page.ctx.strokeStyle = brandBorder;
          page.ctx.lineWidth = Math.max(1, scale);
          page.ctx.fillRect(contentX, page.y, contentW, boxH);
          page.ctx.strokeRect(contentX, page.y, contentW, boxH);

          var noteBarW = Math.max(2.5, Math.round(3 * scale));
          page.ctx.fillStyle = brandRed;
          page.ctx.fillRect(isRtl ? (contentRightX - noteBarW) : contentX, page.y, noteBarW, boxH);

          var anchorX = isRtl ? contentRightX - Math.round(12 * scale) : contentX + Math.round(12 * scale);
          page.ctx.fillStyle = brandMuted;
          page.ctx.font = 'bold ' + wideLabelSz + 'px ' + fontStack;
          drawSmartLine(page.ctx, lblText, anchorX, page.y + Math.round(14 * scale), contentW - Math.round(24 * scale), isRtl);

          page.ctx.fillStyle = brandText;
          page.ctx.font = wideFontSz + 'px ' + fontStack;
          chunk.forEach(function (ln, li) {
            drawSmartLine(page.ctx, ln, anchorX, page.y + Math.round(29 * scale) + li * wideLineH, contentW - Math.round(24 * scale), isRtl);
          });
          page.ctx.restore();

          page.y += boxH + wideGap;
          chunkIndex += 1;
        }
      }
      page.y += Math.round(Math.max(2, plan.sectionGap * 0.35) * scale);
    }

    // 2. Structured Table Renderer
    async function renderStructuredTable(tblTitle, tblCols, tblRows, tblMeta) {
      if (!Array.isArray(tblCols) || !tblCols.length) return;
      var tableKind = (tblMeta && tblMeta.kind) || '';
      var headerFill = tableKind === 'pickups'
        ? '#1e3a8a'
        : (tableKind === 'returns' ? '#92400e' : brandDark);
      var headerBorder = tableKind === 'pickups'
        ? '#1d4ed8'
        : (tableKind === 'returns' ? '#b45309' : brandDark);
      var titleAccentColor = tableKind === 'pickups'
        ? '#1d4ed8'
        : (tableKind === 'returns' ? '#b45309' : brandRed);
      var titleBannerBg = tableKind === 'pickups'
        ? '#eff6ff'
        : (tableKind === 'returns' ? '#fffbeb' : '');
      var titleBannerBorder = tableKind === 'pickups'
        ? '#bfdbfe'
        : (tableKind === 'returns' ? '#fde68a' : '');
      var usePortraitStackedCards = Boolean(isPortrait && tblCols.length > 8 && adv.autoColumnWidths !== false);
      var activeCols = usePortraitStackedCards ? tblCols.slice(0, 6) : tblCols;
      var detailCols = usePortraitStackedCards ? tblCols.slice(6) : [];

      var tableW = contentW;
      var colWidths = (core && core.computePdfColumnWidths)
        ? core.computePdfColumnWidths(activeCols, tableW, adv.autoColumnWidths ? null : adv.columnWidths)
        : activeCols.map(function () { return tableW / activeCols.length; });

      var colOffsets = [];
      var running = isRtl ? contentRightX : contentX;
      for (var ci = 0; ci < activeCols.length; ci++) {
        var cwItem = colWidths[ci];
        if (isRtl) {
          running -= cwItem;
          colOffsets.push(running);
        } else {
          colOffsets.push(running);
          running += cwItem;
        }
      }

      var baseFontSize = plan.baseFont || 9.3;
      var headerFontSize = plan.headerFont || baseFontSize;
      var headerFont = 'bold ' + Math.round(headerFontSize * scale) + 'px ' + fontStack;
      var bodyFont = Math.round(baseFontSize * scale) + 'px ' + fontStack;
      var detailLabelFont = 'bold ' + Math.round(Math.max(7.6, baseFontSize * 0.86) * scale) + 'px ' + fontStack;
      var detailValFont = Math.round(Math.max(7.9, baseFontSize * 0.92) * scale) + 'px ' + fontStack;
      var cellPadX = Math.round(plan.cellPadX * scale);
      var cellPadY = Math.round(plan.cellPadY * scale);
      var cellLineH = Math.round(plan.cellLineH * scale);
      var maxCellLines = Math.max(isPortrait ? 4 : 3, Number(plan.maxCellLines || 3));

      function formatTableCell(col, row) {
        if (core && core.formatReportCellValue) {
          return core.formatReportCellValue(col, row, lang, { timeFormat: activePdfTf });
        }
        var v = typeof col.value === 'function' ? col.value(row) : row[col.key];
        if (Array.isArray(v)) return v.join('، ') || '-';
        return v !== undefined && v !== null && v !== '' ? String(v) : '-';
      }

      page.ctx.font = headerFont;
      var headerWrapped = activeCols.map(function (col, idx) {
        var lbl = (lang === 'en' && col.labelEn) ? col.labelEn : col.label;
        return wrapCanvasText(page.ctx, lbl || col.key || '', Math.max(20, colWidths[idx] - cellPadX * 2), 2);
      });
      var maxHeaderLines = Math.max.apply(null, headerWrapped.map(function (l) { return l.length; }).concat([1]));
      var headerRowH = adv.showTableHeaders
        ? Math.max(Math.round((headerFontSize * 2.1) * scale), maxHeaderLines * cellLineH + cellPadY * 2)
        : 0;

      function drawTableHeader(p) {
        if (!adv.showTableHeaders || headerRowH <= 0) return;
        p.ctx.fillStyle = headerFill;
        p.ctx.fillRect(contentX, p.y, tableW, headerRowH);
        p.ctx.strokeStyle = headerBorder;
        p.ctx.lineWidth = Math.max(1, 0.8 * scale);
        p.ctx.strokeRect(contentX, p.y, tableW, headerRowH);
        // Brand bottom accent rule under table header
        if (!tableKind || tableKind === 'main') {
          p.ctx.fillStyle = brandRed;
          p.ctx.fillRect(contentX, p.y + headerRowH - Math.max(2, Math.round(2 * scale)), tableW, Math.max(2, Math.round(2 * scale)));
        }

        p.ctx.fillStyle = '#ffffff';
        p.ctx.font = headerFont;
        activeCols.forEach(function (col, cIdx) {
          var cellX = colOffsets[cIdx];
          var cellW = colWidths[cIdx];
          p.ctx.save();
          p.ctx.beginPath();
          p.ctx.rect(cellX + 1, p.y + 1, Math.max(1, cellW - 2), headerRowH - 2);
          p.ctx.clip();

          var lines = headerWrapped[cIdx];
          var anchorX = isRtl ? cellX + cellW - cellPadX : cellX + cellPadX;
          lines.forEach(function (ln, li) {
            var ly = p.y + cellPadY + Math.round(headerFontSize * scale) + li * cellLineH;
            drawSmartLine(p.ctx, ln, anchorX, ly, cellW - cellPadX * 2, isRtl);
          });
          p.ctx.restore();

          if (cIdx > 0) {
            p.ctx.beginPath();
            p.ctx.strokeStyle = 'rgba(255,255,255,0.16)';
            p.ctx.moveTo(isRtl ? cellX + cellW : cellX, p.y);
            p.ctx.lineTo(isRtl ? cellX + cellW : cellX, p.y + headerRowH);
            p.ctx.stroke();
          }
        });
        p.y += headerRowH;
      }

      var titleBlockH = tblTitle ? Math.round(Math.max(24, plan.baseFont * 2.5) * scale) : 0;
      page = ensureSpace(page, titleBlockH + headerRowH + Math.round(28 * scale));

      if (tblTitle) {
        var tblTitleSz = Math.round(Math.max(10, plan.baseFont * 1.18) * scale);
        if (titleBannerBg) {
          var banH = Math.round(20 * scale);
          page.ctx.save();
          page.ctx.fillStyle = titleBannerBg;
          page.ctx.strokeStyle = titleBannerBorder;
          page.ctx.lineWidth = Math.max(1, 0.8 * scale);
          page.ctx.fillRect(contentX, page.y, tableW, banH);
          page.ctx.strokeRect(contentX, page.y, tableW, banH);
          var barW = Math.round(4 * scale);
          page.ctx.fillStyle = titleAccentColor;
          page.ctx.fillRect(isRtl ? (contentRightX - barW) : contentX, page.y, barW, banH);
          page.ctx.fillStyle = titleAccentColor;
          page.ctx.font = 'bold ' + tblTitleSz + 'px ' + fontStack;
          var textOffset = Math.round(10 * scale);
          drawSmartLine(page.ctx, tblTitle, isRtl ? (contentRightX - textOffset) : (contentX + textOffset), page.y + Math.round(13.5 * scale), tableW - textOffset * 2, isRtl);
          page.ctx.restore();
          page.y += banH + Math.round(4 * scale);
        } else {
          page.ctx.fillStyle = titleAccentColor;
          page.ctx.font = 'bold ' + tblTitleSz + 'px ' + fontStack;
          drawSmartLine(page.ctx, tblTitle, isRtl ? contentRightX : contentX, page.y + Math.round(13 * scale), tableW, isRtl);
          page.y += titleBlockH;
        }
      }

      if (!Array.isArray(tblRows) || tblRows.length === 0) {
        drawTableHeader(page);
        page.ctx.fillStyle = brandSurface;
        page.ctx.fillRect(contentX, page.y, tableW, Math.round(26 * scale));
        page.ctx.strokeStyle = brandBorder;
        page.ctx.strokeRect(contentX, page.y, tableW, Math.round(26 * scale));
        page.ctx.fillStyle = brandMuted;
        page.ctx.font = bodyFont;
        page.ctx.textAlign = 'center';
        page.ctx.fillText(isRtl ? 'لا توجد سجلات مطابقة في هذا القسم.' : 'No matching records found in this section.', contentX + tableW / 2, page.y + Math.round(17 * scale));
        page.y += Math.round(32 * scale);
      } else {
        drawTableHeader(page);

        var rowsOnPage = 0;
        var maxRowsLimit = Number(plan.maxRowsPerPage || 0);
        for (var ri = 0; ri < tblRows.length; ri++) {
          if (ri > 0 && ri % 18 === 0) {
            await yieldMainThread();
            throwIfAborted(signal);
          }
          var row = tblRows[ri];
          page.ctx.font = bodyFont;
          var cellLines = activeCols.map(function (col, cIdx) {
            var formatted = formatTableCell(col, row);
            var cellInnerW = Math.max(20, colWidths[cIdx] - cellPadX * 2);
            var isAtomicToken = (col.formatType === 'ltr' || col.formatType === 'date' || col.formatType === 'time' || col.formatType === 'number') &&
              formatted.length <= 16 &&
              formatted.indexOf(' ') === -1 &&
              formatted.indexOf('\n') === -1;
            if (isAtomicToken && page.ctx.measureText(formatted).width <= cellInnerW * 1.45) {
              return [formatted];
            }
            var isLongCol = isLongWrappedColumn(col);
            return wrapCanvasText(page.ctx, formatted, cellInnerW, {
              unclipped: isLongCol && adv.notesFullUnclipped,
              preserveLineBreaks: isLongCol && adv.notesPreserveLineBreaks,
              maxLines: (isLongCol && adv.notesFullUnclipped) ? 0 : maxCellLines
            });
          });
          var maxLines = Math.max.apply(null, cellLines.map(function (l) { return l.length; }).concat([1]));
          var primaryRowH = Math.max(Math.round((baseFontSize * 1.9) * scale), maxLines * cellLineH + cellPadY * 2);

          // Portrait detail sub-grid for columns beyond index 5 (no squeezing or mid-number wrap)
          var detailBlocks = [];
          var detailGridH = 0;
          if (usePortraitStackedCards && detailCols.length > 0) {
            var detailLineH = Math.max(Math.round(cellLineH * 0.92), Math.round(11 * scale));
            var detailPadY = Math.round(5 * scale);
            var halfColW = Math.floor((tableW - cellPadX * 3) / 2);
            var inlinePair = [];
            var buildDetailBlock = function (dCol, boxW, isFull) {
              var dLbl = ((lang === 'en' && dCol.labelEn) ? dCol.labelEn : dCol.label) + ': ';
              var dVal = formatTableCell(dCol, row);
              page.ctx.font = detailLabelFont;
              var lblW = page.ctx.measureText(dLbl).width + Math.round(4 * scale);
              page.ctx.font = detailValFont;
              var isLongD = isLongWrappedColumn(dCol);
              var valMaxW = Math.max(36, boxW - (isFull ? lblW : Math.min(lblW, boxW * 0.45)));
              var wrappedD = wrapCanvasText(page.ctx, dVal, valMaxW, {
                unclipped: isLongD && adv.notesFullUnclipped,
                preserveLineBreaks: isLongD && adv.notesPreserveLineBreaks,
                maxLines: (isLongD && adv.notesFullUnclipped) ? 0 : 3
              });
              return {
                label: dLbl,
                lblW: lblW,
                lines: wrappedD,
                isFull: isFull,
                h: Math.max(detailLineH, wrappedD.length * detailLineH)
              };
            };

            for (var dIdx = 0; dIdx < detailCols.length; dIdx++) {
              var dc = detailCols[dIdx];
              var isFullRow = isLongWrappedColumn(dc) || dc.key === 'assignedEmployeeNames';
              if (isFullRow) {
                if (inlinePair.length > 0) {
                  var pairH0 = Math.max.apply(null, inlinePair.map(function (b) { return b.h; }));
                  detailBlocks.push({ type: 'pair', items: inlinePair, h: pairH0 });
                  detailGridH += pairH0 + Math.round(3 * scale);
                  inlinePair = [];
                }
                var fullBlk = buildDetailBlock(dc, tableW - cellPadX * 2, true);
                detailBlocks.push({ type: 'full', item: fullBlk, h: fullBlk.h });
                detailGridH += fullBlk.h + Math.round(3 * scale);
              } else {
                inlinePair.push(buildDetailBlock(dc, halfColW, false));
                if (inlinePair.length === 2) {
                  var pairH = Math.max(inlinePair[0].h, inlinePair[1].h);
                  detailBlocks.push({ type: 'pair', items: inlinePair, h: pairH });
                  detailGridH += pairH + Math.round(3 * scale);
                  inlinePair = [];
                }
              }
            }
            if (inlinePair.length > 0) {
              var tailH = inlinePair[0].h;
              detailBlocks.push({ type: 'pair', items: inlinePair, h: tailH });
              detailGridH += tailH + Math.round(3 * scale);
            }
            if (detailGridH > 0) {
              detailGridH += detailPadY * 2;
            }
          }

          var rowH = primaryRowH + detailGridH;

          var hitRowCap = maxRowsLimit > 0 && rowsOnPage >= maxRowsLimit;
          if (hitRowCap || (page.y + rowH > ch - footerReserve)) {
            page = newPage();
            drawHeader(page, true);
            if (adv.repeatTableHeader && adv.showTableHeaders) {
              drawTableHeader(page);
            }
            rowsOnPage = 0;
          }

          page.ctx.fillStyle = ri % 2 === 0 ? '#ffffff' : brandSurface;
          page.ctx.fillRect(contentX, page.y, tableW, rowH);
          page.ctx.strokeStyle = brandBorder;
          page.ctx.lineWidth = Math.max(0.75, 0.8 * scale);
          page.ctx.strokeRect(contentX, page.y, tableW, rowH);

          page.ctx.fillStyle = brandText;
          page.ctx.font = bodyFont;

          activeCols.forEach(function (col, cIdx) {
            var cellX = colOffsets[cIdx];
            var cellW = colWidths[cIdx];

            if (cIdx > 0) {
              page.ctx.beginPath();
              page.ctx.strokeStyle = brandBorder;
              page.ctx.moveTo(isRtl ? cellX + cellW : cellX, page.y);
              page.ctx.lineTo(isRtl ? cellX + cellW : cellX, page.y + primaryRowH);
              page.ctx.stroke();
            }

            page.ctx.save();
            page.ctx.beginPath();
            page.ctx.rect(cellX + 1, page.y + 1, Math.max(1, cellW - 2), primaryRowH - 2);
            page.ctx.clip();

            var lines = cellLines[cIdx];
            var anchorX = isRtl ? cellX + cellW - cellPadX : cellX + cellPadX;
            lines.forEach(function (ln, li) {
              var ly = page.y + cellPadY + Math.round(baseFontSize * scale) + li * cellLineH;
              drawSmartLine(page.ctx, ln, anchorX, ly, cellW - cellPadX * 2, isRtl);
            });
            page.ctx.restore();
          });

          if (usePortraitStackedCards && detailGridH > 0) {
            var detTopY = page.y + primaryRowH;
            page.ctx.save();
            page.ctx.beginPath();
            page.ctx.strokeStyle = brandBorder;
            page.ctx.lineWidth = Math.max(0.75, 0.7 * scale);
            page.ctx.moveTo(contentX + cellPadX, detTopY);
            page.ctx.lineTo(contentRightX - cellPadX, detTopY);
            page.ctx.stroke();

            var detLineH = Math.max(Math.round(cellLineH * 0.92), Math.round(11 * scale));
            var curY = detTopY + Math.round(5 * scale) + Math.round(baseFontSize * 0.88 * scale);
            var halfW = Math.floor((tableW - cellPadX * 3) / 2);

            detailBlocks.forEach(function (blk) {
              if (blk.type === 'full') {
                var itm = blk.item;
                var startX = isRtl ? (contentRightX - cellPadX) : (contentX + cellPadX);
                page.ctx.font = detailLabelFont;
                page.ctx.fillStyle = brandMuted;
                drawSmartLine(page.ctx, itm.label, startX, curY, itm.lblW, isRtl);
                var valAnchor = isRtl ? (startX - itm.lblW) : (startX + itm.lblW);
                var valMax = Math.max(40, tableW - cellPadX * 2 - itm.lblW);
                page.ctx.font = detailValFont;
                page.ctx.fillStyle = brandText;
                itm.lines.forEach(function (ln, li) {
                  drawSmartLine(page.ctx, ln, valAnchor, curY + li * detLineH, valMax, isRtl);
                });
              } else if (blk.type === 'pair') {
                blk.items.forEach(function (itm, slotIdx) {
                  var slotX = isRtl
                    ? (contentRightX - cellPadX - slotIdx * (halfW + cellPadX))
                    : (contentX + cellPadX + slotIdx * (halfW + cellPadX));
                  page.ctx.font = detailLabelFont;
                  page.ctx.fillStyle = brandMuted;
                  drawSmartLine(page.ctx, itm.label, slotX, curY, Math.min(itm.lblW, halfW * 0.52), isRtl);
                  var usedLblW = Math.min(itm.lblW, halfW * 0.52);
                  var vX = isRtl ? (slotX - usedLblW) : (slotX + usedLblW);
                  var vMax = Math.max(30, halfW - usedLblW);
                  page.ctx.font = detailValFont;
                  page.ctx.fillStyle = brandText;
                  itm.lines.forEach(function (ln, li) {
                    drawSmartLine(page.ctx, ln, vX, curY + li * detLineH, vMax, isRtl);
                  });
                });
              }
              curY += blk.h + Math.round(3 * scale);
            });
            page.ctx.restore();
          }

          page.y += rowH + (usePortraitStackedCards ? Math.round(4 * scale) : 0);
          rowsOnPage += 1;
        }
        page.y += Math.round(plan.sectionGap * scale);
      }
    }

    for (var ti = 0; ti < effectiveTables.length; ti++) {
      var tbItem = effectiveTables[ti];
      if (!tbItem || !Array.isArray(tbItem.columns) || !tbItem.columns.length) continue;
      await renderStructuredTable(tbItem.title || '', tbItem.columns, tbItem.rows || [], { kind: tbItem.kind || '' });
    }

    if (effectiveMainCols.length > 0) {
      await renderStructuredTable('', effectiveMainCols, rows, { kind: 'main' });
    }

    // 3. Extra Sections (Notes, FollowUps, Extensions, Problems) with Unclipped Line-Break Preservation & Multi-Page Continuation
    if (extraSections.length > 0 && plan.breakBeforeExtra && page.y > Math.round((plan.headerH + plan.headerGap + 40) * scale)) {
      page = newPage();
      drawHeader(page, true);
    }

    var extraTitleSz = Math.round(Math.max(10, plan.baseFont * 1.24) * scale);
    var defaultBodyMult = 1.02;
    var noteScaleMult = adv.notesFontSize === 'small' ? 0.9 : (adv.notesFontSize === 'large' ? 1.2 : 1.04);
    var maxExtraPerPage = Number(plan.maxExtraPerPage || 0);
    var extraCountOnPage = 0;

    for (var sIdx = 0; sIdx < extraSections.length; sIdx++) {
      var sec = extraSections[sIdx];
      var secLines = Array.isArray(sec.lines) ? sec.lines : [];
      if (!secLines.length) continue;
      var isNotesSec = isNoteExtraSection(sec);
      var mult = isNotesSec ? noteScaleMult : defaultBodyMult;
      var secBodySz = Math.round(Math.max(8.0, plan.baseFont * mult) * scale);
      var secLineH = Math.round(plan.extraLineH * (isNotesSec ? (noteScaleMult / 1.02) : 1) * scale);
      var secBlockPad = Math.round(plan.extraBlockPad * scale);

      page = ensureSpace(page, Math.round(38 * scale));

      page.ctx.fillStyle = brandRed;
      page.ctx.font = 'bold ' + extraTitleSz + 'px ' + fontStack;
      drawSmartLine(page.ctx, sec.title || '', isRtl ? contentRightX : contentX, page.y + Math.round(13 * scale), contentW, isRtl);
      page.y += Math.round(Math.max(18, plan.baseFont * 2.2) * scale);

      var maxLineW = contentW - Math.round(24 * scale);
      for (var liIdx = 0; liIdx < secLines.length; liIdx++) {
        var rawLine = String(secLines[liIdx] === undefined || secLines[liIdx] === null ? '' : secLines[liIdx]);
        var hasNewlines = rawLine.indexOf('\n') !== -1 || rawLine.indexOf('\r') !== -1;
        var textToWrap = (isNotesSec && hasNewlines) ? rawLine : ('• ' + rawLine);
        page.ctx.font = secBodySz + 'px ' + fontStack;

        var wrapped = wrapCanvasText(page.ctx, textToWrap, maxLineW, {
          unclipped: adv.notesFullUnclipped,
          preserveLineBreaks: adv.notesPreserveLineBreaks,
          maxLines: adv.notesFullUnclipped ? 0 : Math.max(3, plan.maxCellLines + 1)
        });

        var chunkOffset = 0;
        while (chunkOffset < wrapped.length) {
          var singleChunkAvail = (ch - footerReserve) - page.y;
          var minBlockH = secLineH + secBlockPad;
          if ((maxExtraPerPage > 0 && extraCountOnPage >= maxExtraPerPage) || singleChunkAvail < minBlockH) {
            page = newPage();
            drawHeader(page, true);
            extraCountOnPage = 0;
            singleChunkAvail = (ch - footerReserve) - page.y;
          }
          var fitCount = Math.max(1, Math.floor((singleChunkAvail - secBlockPad) / Math.max(1, secLineH)));
          var lineChunk = wrapped.slice(chunkOffset, chunkOffset + fitCount);
          chunkOffset += lineChunk.length;
          var blockH = lineChunk.length * secLineH + secBlockPad;

          page.ctx.fillStyle = brandSurface;
          page.ctx.fillRect(contentX, page.y - Math.round(2 * scale), contentW, blockH - Math.round(2 * scale));
          page.ctx.fillStyle = brandRed;
          page.ctx.fillRect(isRtl ? contentRightX - Math.round(3 * scale) : contentX, page.y - Math.round(2 * scale), Math.round(3 * scale), blockH - Math.round(2 * scale));

          page.ctx.fillStyle = brandText;
          page.ctx.font = secBodySz + 'px ' + fontStack;
          lineChunk.forEach(function (ln, li) {
            var anchorX = isRtl ? contentRightX - Math.round(12 * scale) : contentX + Math.round(12 * scale);
            drawSmartLine(page.ctx, ln, anchorX, page.y + Math.round((plan.baseFont * mult * 1.05) * scale) + li * secLineH, maxLineW, isRtl);
          });
          page.y += blockH;
          extraCountOnPage += 1;
        }
      }
      page.y += Math.round(Math.max(6, plan.sectionGap * 0.75) * scale);
    }

    // 4. Charts Grid (Portrait: 1 full-width col; Landscape: 2-col grid)
    if (validCharts.length > 0) {
      throwIfAborted(signal);
      var loadedCharts = await Promise.all(validCharts.map(function (chImg) {
        return new Promise(function (res) {
          var im = new Image();
          im.onload = function () { res({ title: chImg.title || '', img: im }); };
          im.onerror = function () { res(null); };
          im.src = chImg.dataUrl;
        });
      }));
      throwIfAborted(signal);
      var readyCharts = loadedCharts.filter(Boolean);
      if (readyCharts.length > 0) {
        if (plan.breakBeforeCharts && page.y > Math.round((plan.headerH + plan.headerGap + 40) * scale)) {
          page = newPage();
          drawHeader(page, true);
        }
        var chartGap = Math.round(plan.chartGap * scale);
        var colsCharts = isPortrait
          ? 1
          : Math.min(readyCharts.length, Math.max(1, Number(plan.chartCols || (readyCharts.length > 1 ? 2 : 1))));
        var slotW = (contentW - (colsCharts - 1) * chartGap) / colsCharts;
        var cardChartH = Math.round(plan.chartH * scale);
        var chartTitleSz = Math.round(Math.max(8.8, plan.baseFont * 1.06) * scale);

        for (var chIdx = 0; chIdx < readyCharts.length; chIdx += colsCharts) {
          page = ensureSpace(page, cardChartH + chartGap);
          var pairCharts = readyCharts.slice(chIdx, chIdx + colsCharts);
          pairCharts.forEach(function (item, idxInPair) {
            var bx = isRtl
              ? contentRightX - (idxInPair + 1) * slotW - idxInPair * chartGap
              : contentX + idxInPair * (slotW + chartGap);
            page.ctx.fillStyle = '#ffffff';
            page.ctx.strokeStyle = brandBorder;
            page.ctx.lineWidth = Math.max(1, scale);
            page.ctx.fillRect(bx, page.y, slotW, cardChartH);
            page.ctx.strokeRect(bx, page.y, slotW, cardChartH);

            page.ctx.fillStyle = brandRed;
            page.ctx.fillRect(bx, page.y, slotW, Math.max(2, Math.round(2.5 * scale)));

            page.ctx.fillStyle = brandDark;
            page.ctx.font = 'bold ' + chartTitleSz + 'px ' + fontStack;
            drawSmartLine(page.ctx, item.title, isRtl ? bx + slotW - Math.round(10 * scale) : bx + Math.round(10 * scale), page.y + Math.round(18 * scale), slotW - Math.round(20 * scale), isRtl);

            var availW = slotW - Math.round(20 * scale);
            var availH = cardChartH - Math.round(30 * scale);
            var ratio = item.img.width / Math.max(1, item.img.height);
            var drawW = availW;
            var drawH = drawW / ratio;
            if (drawH > availH) {
              drawH = availH;
              drawW = drawH * ratio;
            }
            var drawX = bx + (slotW - drawW) / 2;
            var drawY = page.y + Math.round(24 * scale) + (availH - drawH) / 2;
            page.ctx.drawImage(item.img, drawX, drawY, drawW, drawH);
          });
          page.y += cardChartH + chartGap;
        }
      }
    }

    // 5. Footers, Page Numbers + Real Compression
    var totalPages = pages.length;
    var pageImages = [];
    var footerLineY = ch - Math.round(Math.max(20, (footerReserve / scale) * 0.78) * scale);
    var footerTextY = ch - Math.round(Math.max(8, (footerReserve / scale) * 0.34) * scale);
    var footerFontSz = Math.round(Math.max(8.0, plan.baseFont * 0.94) * scale);
    var imgCompressionMode = plan.imageCompression || 'MEDIUM';
    var jpegQuality = Number(plan.jpegQuality || 0.76);

    for (var idx = 0; idx < pages.length; idx++) {
      throwIfAborted(signal);
      if (idx > 0 && idx % 3 === 0) {
        await yieldMainThread();
        throwIfAborted(signal);
      }
      var p = pages[idx];
      if (adv.showFooter || adv.showPageNumbers) {
        p.ctx.strokeStyle = brandBorder;
        p.ctx.lineWidth = Math.max(1, scale);
        p.ctx.beginPath();
        p.ctx.moveTo(contentX, footerLineY);
        p.ctx.lineTo(contentRightX, footerLineY);
        p.ctx.stroke();

        var footerParts = [];
        if (adv.showFooter) footerParts.push('RENTAL GATE CRM');
        if (adv.showPageNumbers) {
          footerParts.push(lang === 'en'
            ? ('Page ' + (idx + 1) + ' of ' + totalPages)
            : ('صفحة ' + (idx + 1) + ' من ' + totalPages));
        }
        p.ctx.fillStyle = brandMuted;
        p.ctx.font = footerFontSz + 'px ' + fontStack;
        p.ctx.textAlign = 'center';
        p.ctx.fillText(footerParts.join('  —  '), contentX + contentW / 2, footerTextY);
      }

      if (idx > 0) doc.addPage(paperSize, orientation);
      var jpegData = p.canvas.toDataURL('image/jpeg', jpegQuality);
      pageImages.push(jpegData);
      doc.addImage(jpegData, 'JPEG', 0, 0, pageWmm, pageHmm, 'rg_p_' + idx, imgCompressionMode);
    }

    throwIfAborted(signal);
    var actualReadabilityWarning = Boolean(plan.readabilityWarning || totalPages > plan.targetPages);
    var actualWarningMsg = plan.warningMessage || '';
    if (actualReadabilityWarning && !actualWarningMsg) {
      actualWarningMsg = lang === 'en'
        ? ('Some content requires additional pages (' + totalPages + ' pages minimum) to maintain readability.')
        : ('بعض المحتوى يتطلب صفحات إضافية (' + totalPages + ' صفحات على الأقل) للحفاظ على وضوح القراءة.');
    }

    var pdfFilename = options.filename || 'rental-gate-report.pdf';
    var pdfBlob = doc.output('blob');
    if (options.returnStatsOnly) {
      return {
        filename: pdfFilename,
        pages: totalPages,
        sizeBytes: pdfBlob.size,
        targetPages: plan.targetPages,
        preset: plan.preset,
        quality: plan.quality,
        optimizeFileSize: plan.optimizeFileSize,
        readabilityWarning: actualReadabilityWarning,
        warningMessage: actualWarningMsg
      };
    }
    if (options.previewOnly) {
      return {
        filename: pdfFilename,
        pages: totalPages,
        sizeBytes: pdfBlob.size,
        blob: pdfBlob,
        paperSize: paperSize,
        orientation: orientation,
        pageWidthMm: pageWmm,
        pageHeightMm: pageHmm,
        pageWidthPx: cw,
        pageHeightPx: ch,
        pageImages: pageImages,
        targetPages: plan.targetPages,
        preset: plan.preset,
        quality: plan.quality,
        optimizeFileSize: plan.optimizeFileSize,
        readabilityWarning: actualReadabilityWarning,
        warningMessage: actualWarningMsg,
        layoutPlan: plan
      };
    }
    doc.save(pdfFilename);
    return {
      filename: pdfFilename,
      pages: totalPages,
      sizeBytes: pdfBlob.size,
      targetPages: plan.targetPages,
      preset: plan.preset,
      quality: plan.quality,
      optimizeFileSize: plan.optimizeFileSize,
      readabilityWarning: actualReadabilityWarning,
      warningMessage: actualWarningMsg
    };
  }

  var REPORT_TYPES = [
    { id: 'all_reservations', labelAr: 'جميع الحجوزات', labelEn: 'All Reservations' },
    { id: 'by_status', labelAr: 'الحجوزات حسب الحالة', labelEn: 'Reservations by Status' },
    { id: 'employee_performance', labelAr: 'أداء الموظفين', labelEn: 'Employee Performance' },
    { id: 'followups_log', labelAr: 'سجل المتابعات', labelEn: 'Follow-Ups Log' },
    { id: 'problems', labelAr: 'المشكلات', labelEn: 'Problems' },
    { id: 'priorities', labelAr: 'الأولويات', labelEn: 'Priorities' },
    { id: 'unfollowed', labelAr: 'الحجوزات غير المتابعة', labelEn: 'Unfollowed Reservations' },
    { id: 'extensions', labelAr: 'التمديدات', labelEn: 'Extensions' },
    { id: 'customers', labelAr: 'العملاء', labelEn: 'Customers' }
  ];

  var RESERVATION_COLUMNS = (root.RGCrmCore && root.RGCrmCore.REPORT_COLUMNS_BY_TYPE && root.RGCrmCore.REPORT_COLUMNS_BY_TYPE.all_reservations)
    ? root.RGCrmCore.REPORT_COLUMNS_BY_TYPE.all_reservations
    : [
        { key: 'reservationNumber', label: 'رقم الحجز' },
        { key: 'customerName', label: 'اسم العميل' },
        { key: 'customerPhone', label: 'الجوال' },
        { key: 'companyName', label: 'الشركة' },
        { key: 'branchName', label: 'الفرع' },
        { key: 'carName', label: 'السيارة' },
        { key: 'startDate', label: 'بداية الحجز' },
        { key: 'endDate', label: 'نهاية الحجز' },
        { key: 'originalStatusAr', label: 'حالة الحجز الأصلية' },
        { key: 'internalStatus', label: 'حالة المتابعة الداخلية' },
        { key: 'assignedEmployeeNames', label: 'الموظفون المسؤولون' },
        { key: 'priority', label: 'الأولوية' },
        { key: 'totalAmount', label: 'الإجمالي' },
        { key: 'lastUpdateText', label: 'آخر تحديث' },
        { key: 'lastUpdatedByName', label: 'آخر موظف' }
      ];

  function getReportLabel(reportType, lang) {
    var found = REPORT_TYPES.find(function (rt) { return rt.id === reportType; });
    if (!found) return reportType;
    return lang === 'en' ? found.labelEn : found.labelAr;
  }

  async function render(container, ctx) {
    var t = ctx.t;
    var state = Object.assign(
      { reportType: 'all_reservations', dateFrom: '', dateTo: '', employeeId: '', company: '', branch: '', rows: [] },
      ctx.state.reports || {}
    );
    ctx.state.reports = state;
    if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();

    var empState = (root.RGApp && root.RGApp.getEmployeesState) ? root.RGApp.getEmployeesState() : null;
    var hasPreloadedEmps = Boolean(empState && empState.loaded && Array.isArray(empState.items) && empState.items.length > 0);
    var empRes = hasPreloadedEmps
      ? { success: true, data: { items: empState.items } }
      : await root.RGApi.callApi('getEmployees', {});
    var employees = (empRes.success && empRes.data.items) || [];
    var facets = { companies: [], branches: [] };
    var coreRep = root.RGCrmCore || {};
    var curRepUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var canViewRepCharts = !coreRep.canUserViewSubSection || coreRep.canUserViewSubSection(curRepUser, 'sub_view_rep_charts');
    var canViewRepRates = !coreRep.canUserViewSubSection || coreRep.canUserViewSubSection(curRepUser, 'sub_view_prb_rates');
    var canUseRepHandover = !coreRep.canUserUseActionButton || coreRep.canUserUseActionButton(curRepUser, 'act_handover_pdf');
    var canUseRepExcel = !coreRep.canUserUseActionButton || coreRep.canUserUseActionButton(curRepUser, 'act_export_excel');
    var canUseRepPdf = !coreRep.canUserUseActionButton || coreRep.canUserUseActionButton(curRepUser, 'act_export_pdf');

    var canViewCustomersRep = !coreRep.canUserViewRoute || coreRep.canUserViewRoute(curRepUser, 'customers');
    var canViewCustIdRep = Boolean(coreRep.canUserViewCustomerId && coreRep.canUserViewCustomerId(curRepUser));
    function getSafeReportColumns(rTypeKey, sampleRows) {
      var rawCols = (coreRep && coreRep.getReportColumns)
        ? coreRep.getReportColumns(rTypeKey, sampleRows)
        : RESERVATION_COLUMNS;
      if (canViewCustIdRep) return rawCols;
      return rawCols.filter(function (col) {
        return col && col.key !== 'idNumber' && col.key !== 'customerIdNumber';
      });
    }
    var visibleReportTypes = REPORT_TYPES.filter(function (rt) {
      return rt.id !== 'customers' || canViewCustomersRep;
    });
    if (state.reportType === 'customers' && !canViewCustomersRep) {
      state.reportType = 'all_reservations';
    }

    container.innerHTML =
      '<div class="surface-card rg-stagger-in">' +
        '<div class="section-header">' +
          '<div><h2 class="section-title">' + t('nav_reports') + '</h2><p class="section-subtitle">' + t('reports_subtitle') + '</p></div>' +
          '<div class="toolbar-row" style="margin-bottom:0;">' +
            ((root.RGHandover && canUseRepHandover) ? '<button type="button" class="btn" id="btn-shift-handover-modal">' + (ctx.lang === 'en' ? 'Shift Handover (PDF)' : 'ملخص تسليم الوردية (PDF)') + '</button>' : '') +
            ((root.RGExportMenu && (canUseRepPdf || canUseRepExcel))
              ? root.RGExportMenu.renderHtml({
                  wrapId: 'rep-export-wrap',
                  btnId: 'rep-export-btn',
                  lang: ctx.lang,
                  canPdf: canUseRepPdf,
                  canExcel: canUseRepExcel
                })
              : (canUseRepPdf ? '<button type="button" class="btn btn-primary" id="btn-rep-pdf-studio">' + (ctx.lang === 'en' ? 'Export' : 'تصدير') + '</button>' : '')) +
          '</div>' +
        '</div>' +
        '<div class="segmented-control" id="report-type-tabs" style="margin-bottom:16px;">' +
          visibleReportTypes.map(function (rt) {
            var active = state.reportType === rt.id ? ' active' : '';
            var lbl = ctx.lang === 'en' ? rt.labelEn : rt.labelAr;
            return '<button type="button" class="segmented-btn' + active + '" data-rtype="' + rt.id + '">' + lbl + '</button>';
          }).join('') +
        '</div>' +
        '<div class="filter-grid">' +
          '<input type="date" class="input" id="rep-from" data-rg-range-pair="rep-range" data-rg-range-role="start" value="' + escAttr(state.dateFrom || '') + '" aria-label="' + t('from_date') + '">' +
          '<input type="date" class="input" id="rep-to" data-rg-range-pair="rep-range" data-rg-range-role="end" value="' + escAttr(state.dateTo || '') + '" aria-label="' + t('to_date') + '">' +
          '<select class="select" id="rep-emp" aria-label="' + t('employee') + '"><option value="">' + t('all_employees') + '</option>' +
            employees.map(function (e) { return '<option value="' + escAttr(e.id) + '"' + (state.employeeId === e.id ? ' selected' : '') + '>' + escAttr(e.name) + '</option>'; }).join('') +
          '</select>' +
          '<select class="select" id="rep-company" aria-label="' + t('company') + '"><option value="">' + t('all_companies') + '</option>' +
            (state.company ? '<option value="' + escAttr(state.company) + '" selected>' + escAttr(state.company) + '</option>' : '') +
          '</select>' +
          '<select class="select" id="rep-branch" aria-label="' + t('branch') + '"><option value="">' + t('all_branches') + '</option>' +
            (state.branch ? '<option value="' + escAttr(state.branch) + '" selected>' + escAttr(state.branch) + '</option>' : '') +
          '</select>' +
          '<button type="button" class="btn btn-accent" id="rep-run-btn">' + t('generate_report') + '</button>' +
        '</div>' +
        (canViewRepCharts ? (
          '<div id="report-charts-wrap" class="charts-grid" style="margin-bottom:16px;">' +
            '<div class="chart-card"><h3 class="chart-card-title">توزيع بيانات التقرير</h3><div class="chart-canvas-wrap" style="height:220px;"><canvas id="report-chart-primary"></canvas></div></div>' +
            '<div class="chart-card"><h3 class="chart-card-title">التوزيع حسب الشركة / الأولوية</h3><div class="chart-canvas-wrap" style="height:220px;"><canvas id="report-chart-secondary"></canvas></div></div>' +
          '</div>' +
          '<div class="chart-card" id="rep-peak-heatmap-card" style="margin-bottom:16px;">' +
            '<div class="chart-card-head">' +
              '<h3 class="chart-card-title">' + (ctx.lang === 'en' ? 'Peak Hours Heatmap (Shift Planning)' : 'مصفوفة ساعات الذروة (تخطيط الورديات)') + '</h3>' +
              '<span class="chart-sub-hint">' + (ctx.lang === 'en' ? '7 Days × 24 Hours' : '7 أيام × 24 ساعة') + '</span>' +
            '</div>' +
            '<div id="rep-peak-heatmap"></div>' +
          '</div>'
        ) : '') +
        (canViewRepRates ? '<div class="chart-card rg-problem-rate-card" id="rep-problem-rates-card" style="margin-bottom:16px;"></div>' : '') +
        '<div id="report-preview-wrap"></div>' +
      '</div>';

    function populateFacetSelects(nextFacets) {
      if (!nextFacets) return;
      facets = nextFacets;
      var compEl = document.getElementById('rep-company');
      var brEl = document.getElementById('rep-branch');
      if (compEl && compEl.getAttribute('data-facets-loaded') !== '1' && Array.isArray(facets.companies)) {
        var prevC = compEl.value || state.company || '';
        var compList = facets.companies.slice();
        if (prevC && compList.indexOf(prevC) === -1) compList.unshift(prevC);
        compEl.innerHTML = '<option value="">' + t('all_companies') + '</option>' +
          compList.map(function (c) { return '<option value="' + escAttr(c) + '">' + escAttr(c) + '</option>'; }).join('');
        compEl.value = prevC;
        compEl.setAttribute('data-facets-loaded', '1');
      }
      if (brEl && brEl.getAttribute('data-facets-loaded') !== '1' && Array.isArray(facets.branches)) {
        var prevB = brEl.value || state.branch || '';
        var brList = facets.branches.slice();
        if (prevB && brList.indexOf(prevB) === -1) brList.unshift(prevB);
        brEl.innerHTML = '<option value="">' + t('all_branches') + '</option>' +
          brList.map(function (b) { return '<option value="' + escAttr(b) + '">' + escAttr(b) + '</option>'; }).join('');
        brEl.value = prevB;
        brEl.setAttribute('data-facets-loaded', '1');
      }
    }

    var previewSeq = 0;

    async function loadPreview(logExport, previewOpts) {
      var pOpts = previewOpts || {};
      var seq = ++previewSeq;
      var wrap = document.getElementById('report-preview-wrap');
      if (wrap && !logExport && !pOpts.silentRefresh) {
        wrap.innerHTML = '<div class="rg-skeleton-table"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      }
      state.dateFrom = document.getElementById('rep-from') ? document.getElementById('rep-from').value : (state.dateFrom || '');
      state.dateTo = document.getElementById('rep-to') ? document.getElementById('rep-to').value : (state.dateTo || '');
      state.employeeId = document.getElementById('rep-emp') ? document.getElementById('rep-emp').value : (state.employeeId || '');
      state.company = document.getElementById('rep-company') ? document.getElementById('rep-company').value : (state.company || '');
      state.branch = document.getElementById('rep-branch') ? document.getElementById('rep-branch').value : (state.branch || '');
      var params = {
        reportType: state.reportType,
        dateFrom: state.dateFrom,
        dateTo: state.dateTo,
        employeeId: state.employeeId,
        company: state.company,
        branch: state.branch,
        logExport: Boolean(logExport),
        silentRefresh: Boolean(pOpts.silentRefresh),
        forceRefresh: Boolean(pOpts.forceRefresh),
        abortKey: 'rep:preview'
      };
      var r = (pOpts.prefetchedData && !pOpts.forceRefresh && Array.isArray(pOpts.prefetchedData.rows))
        ? { success: true, data: pOpts.prefetchedData }
        : await root.RGApi.callApi('getReports', params);
      if (seq !== previewSeq || !container.isConnected) return;
      if (r && r.aborted) return;
      wrap = document.getElementById('report-preview-wrap');
      if (!wrap) return;
      if (!r || !r.success) {
        if (Array.isArray(state.rows) && state.rows.length > 0) {
          if (!pOpts.silentRefresh && ctx && typeof ctx.toast === 'function') {
            ctx.toast((r && r.message) || (ctx.lang === 'en' ? 'Failed to refresh report — showing previous results.' : 'تعذر تحديث التقرير — يتم عرض آخر نتائج متاحة.'), true);
          }
          return;
        }
        wrap.innerHTML =
          '<div class="rg-error-banner" role="alert">' +
            '<div class="rg-error-banner-body">' +
              '<div class="rg-error-banner-title">' + (ctx.lang === 'en' ? 'Failed to load report' : 'تعذر تحميل التقرير') + '</div>' +
              '<div class="rg-error-banner-msg">' + String((r && r.message) || 'تعذر تحميل بيانات التقرير.').replace(/</g, '&lt;') + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-sm btn-primary" id="rep-retry-btn">' + (ctx.lang === 'en' ? 'Retry' : 'إعادة المحاولة') + '</button>' +
          '</div>';
        var repRetry = document.getElementById('rep-retry-btn');
        if (repRetry) repRetry.addEventListener('click', function () { loadPreview(false); });
        return;
      }
      if (r.data && r.data.facets) {
        populateFacetSelects(r.data.facets);
      }
      state.rows = r.data.rows || [];
      if (state.rows.length === 0) {
        wrap.innerHTML = '<div class="empty-state">لا توجد بيانات مطابقة لمعايير التقرير المحددة.</div>';
        renderReportCharts(state.reportType, []);
        return;
      }

      var core = root.RGCrmCore;
      var cols = getSafeReportColumns(state.reportType, state.rows).slice(0, 11);

      renderReportCharts(state.reportType, state.rows);

      wrap.innerHTML =
        '<div class="meta-inline" style="margin-bottom:10px;"><span>عدد السجلات: <strong class="tabular-nums">' + state.rows.length + '</strong></span></div>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr>' +
          cols.map(function (c) {
            var lbl = (ctx.lang === 'en' && c.labelEn) ? c.labelEn : c.label;
            return '<th>' + lbl + '</th>';
          }).join('') +
        '</tr></thead><tbody>' +
          state.rows.slice(0, 50).map(function (row) {
            return '<tr>' + cols.map(function (c) {
              var prevTf = (ctx && ctx.getTimeFormat) ? ctx.getTimeFormat() : ((root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h');
              var formatted = (core && core.formatReportCellValue)
                ? core.formatReportCellValue(c, row, ctx.lang, { timeFormat: prevTf })
                : String(row[c.key] !== undefined && row[c.key] !== null ? row[c.key] : '-');
              var isMono = c.formatType === 'date' || c.formatType === 'datetime' || c.formatType === 'time' || c.formatType === 'ltr';
              var cls = isMono ? 'mono tabular-nums' : 'tabular-nums';
              var st = isMono ? ' style="white-space:nowrap;"' : '';
              return '<td class="' + cls + '"' + st + '>' + formatted + '</td>';
            }).join('') + '</tr>';
          }).join('') +
        '</tbody></table></div>';
    }

    var latestChartsParams = null;
    function renderReportCharts(reportType, rows, chartOpts) {
      latestChartsParams = { reportType: reportType, rows: rows || [] };
      if (!root.Chart) {
        if (typeof root.RGEnsureChartLoaded === 'function') {
          root.RGEnsureChartLoaded().then(function () {
            if (container && container.isConnected && latestChartsParams) {
              renderReportCharts(latestChartsParams.reportType, latestChartsParams.rows, chartOpts);
            }
          }).catch(function () {});
        }
        return;
      }
      destroyCharts();

      var cOpts = chartOpts || {};
      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      var reduced = Boolean(cOpts.instant || (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches));
      var txt = isDark ? '#E5E7EB' : '#292929';
      var mutedTxt = isDark ? '#9CA3AF' : '#686868';
      var gridCol = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(41,41,41,0.08)';
      var segBorder = isDark ? '#14151A' : '#FFFFFF';
      var tooltipOpt = {
        backgroundColor: isDark ? 'rgba(20, 21, 26, 0.96)' : 'rgba(41, 41, 41, 0.96)',
        titleColor: '#FFFFFF',
        bodyColor: '#F3F4F6',
        borderColor: 'rgba(217, 31, 43, 0.45)',
        borderWidth: 1,
        cornerRadius: 11,
        padding: 10,
        titleFont: { family: "'IBM Plex Sans Arabic', sans-serif", weight: '700' },
        bodyFont: { family: "'IBM Plex Sans Arabic', sans-serif" },
        callbacks: {
          label: function (ctxItem) {
            var arr = (ctxItem.dataset && Array.isArray(ctxItem.dataset.data)) ? ctxItem.dataset.data : [];
            var total = arr.reduce(function (acc, val) { return acc + Math.max(0, Number(val || 0)); }, 0);
            var val = Number(ctxItem.raw !== undefined ? ctxItem.raw : 0);
            var pct = total > 0 ? Math.round((val / total) * 100) : 0;
            var lbl = ctxItem.label || ctxItem.dataset.label || '';
            return ' ' + (lbl ? lbl + ': ' : '') + val + ' (' + pct + '%)';
          }
        }
      };
      var donutCenterPlugin = {
        id: 'rgReportDonutCenter',
        afterDraw: function (chart) {
          if (!chart || chart.config.type !== 'doughnut' || !chart.chartArea) return;
          var arr = (chart.data.datasets && chart.data.datasets[0] && chart.data.datasets[0].data) || [];
          var sum = 0;
          for (var i = 0; i < arr.length; i++) {
            var vis = typeof chart.getDataVisibility === 'function' ? chart.getDataVisibility(i) : true;
            if (vis) sum += Number(arr[i] || 0);
          }
          var cx = (chart.chartArea.left + chart.chartArea.right) / 2;
          var cy = (chart.chartArea.top + chart.chartArea.bottom) / 2;
          var darkNow = !chart._rgPdfLightMode && document.documentElement.getAttribute('data-theme') === 'dark';
          var ctx2d = chart.ctx;
          ctx2d.save();
          ctx2d.textAlign = 'center';
          ctx2d.textBaseline = 'middle';
          ctx2d.fillStyle = darkNow ? '#FFFFFF' : '#292929';
          ctx2d.font = "700 22px 'IBM Plex Sans Arabic', sans-serif";
          ctx2d.fillText(String(sum), cx, cy - 7);
          ctx2d.fillStyle = darkNow ? '#9CA3AF' : '#686868';
          ctx2d.font = "600 10.5px 'IBM Plex Sans Arabic', sans-serif";
          ctx2d.fillText(ctx.lang === 'en' ? 'Total' : 'الإجمالي', cx, cy + 12);
          ctx2d.restore();
        }
      };

      var primaryCounts = {};
      var secondaryCounts = {};

      rows.forEach(function (r) {
        var k1 = r.internalStatus || r.status || r.employeeName || r.statusAr || 'غير محدد';
        primaryCounts[k1] = (primaryCounts[k1] || 0) + (reportType === 'employee_performance' ? Number(r.followUpsCount || 0) : 1);

        var k2 = r.companyName || r.extensionTypeAr || r.priority || r.role || r.paymentStatus || 'أخرى';
        secondaryCounts[k2] = (secondaryCounts[k2] || 0) + (reportType === 'employee_performance' ? Number(r.assignedReservations || 0) : 1);
      });

      var c1 = document.getElementById('report-chart-primary');
      var c2 = document.getElementById('report-chart-secondary');
      if (c1) {
        if (typeof root.Chart.getChart === 'function') {
          var ex1 = root.Chart.getChart(c1);
          if (ex1) ex1.destroy();
        }
        var ctx1 = c1.getContext('2d');
        var grad1 = ctx1.createLinearGradient(0, 0, 0, 220);
        grad1.addColorStop(0, '#D91F2B');
        grad1.addColorStop(1, 'rgba(153, 19, 28, 0.72)');
        activeReportChartInstances.push(new root.Chart(ctx1, {
          type: 'bar',
          data: {
            labels: Object.keys(primaryCounts),
            datasets: [{
              label: 'العدد',
              data: Object.values(primaryCounts),
              backgroundColor: grad1,
              hoverBackgroundColor: '#B81722',
              borderRadius: 8,
              borderSkipped: false,
              maxBarThickness: 38
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: reduced ? false : {
              duration: 620,
              easing: 'easeOutQuart',
              delay: function (context) {
                return (context.type === 'data' && context.mode === 'default') ? context.dataIndex * 65 : 0;
              }
            },
            plugins: { legend: { display: false }, tooltip: tooltipOpt },
            scales: {
              x: { ticks: { color: txt, font: { family: "'IBM Plex Sans Arabic', sans-serif", size: 11 } }, grid: { display: false } },
              y: { ticks: { color: mutedTxt, precision: 0, font: { family: "'IBM Plex Sans Arabic', sans-serif", size: 11 } }, grid: { color: gridCol }, beginAtZero: true, grace: '15%' }
            }
          }
        }));
      }
      if (c2) {
        if (typeof root.Chart.getChart === 'function') {
          var ex2 = root.Chart.getChart(c2);
          if (ex2) ex2.destroy();
        }
        activeReportChartInstances.push(new root.Chart(c2.getContext('2d'), {
          type: 'doughnut',
          data: {
            labels: Object.keys(secondaryCounts),
            datasets: [{
              data: Object.values(secondaryCounts),
              backgroundColor: ['#D91F2B', isDark ? '#64748B' : '#292929', '#10B981', '#2563EB', '#D97706', '#7C3AED', '#06B6D4', '#8A8A8A'],
              borderColor: segBorder,
              borderWidth: 2.5,
              hoverOffset: 8
            }]
          },
          plugins: [donutCenterPlugin],
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: reduced ? false : { animateRotate: true, animateScale: true, duration: 760, easing: 'easeOutQuart' },
            cutout: '66%',
            plugins: {
              legend: { position: 'bottom', labels: { color: txt, usePointStyle: true, pointStyle: 'circle', boxWidth: 8, padding: 12, font: { family: "'IBM Plex Sans Arabic', sans-serif", size: 11 } } },
              tooltip: tooltipOpt
            }
          }
        }));
      }
    }

    container._rgRefreshReportCharts = function () {
      if (latestChartsParams && document.getElementById('report-chart-primary')) {
        renderReportCharts(latestChartsParams.reportType, latestChartsParams.rows, { instant: true });
      }
    };

    container.querySelectorAll('[data-rtype]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.reportType = btn.getAttribute('data-rtype');
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        container.querySelectorAll('[data-rtype]').forEach(function (el) {
          el.classList.toggle('active', el === btn);
        });
        loadPreview(false);
      });
    });

    ['rep-from', 'rep-to', 'rep-emp', 'rep-company', 'rep-branch'].forEach(function (fid) {
      var fel = document.getElementById(fid);
      if (!fel) return;
      fel.addEventListener('change', function () {
        state.dateFrom = (document.getElementById('rep-from') && document.getElementById('rep-from').value) || '';
        state.dateTo = (document.getElementById('rep-to') && document.getElementById('rep-to').value) || '';
        state.employeeId = (document.getElementById('rep-emp') && document.getElementById('rep-emp').value) || '';
        state.company = (document.getElementById('rep-company') && document.getElementById('rep-company').value) || '';
        state.branch = (document.getElementById('rep-branch') && document.getElementById('rep-branch').value) || '';
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        loadPreview(false).then(function () {
          loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
        });
      });
    });

    function renderProblemRatesSection(resItems, prbItems) {
      var host = document.getElementById('rep-problem-rates-card');
      if (!host) return;
      var core = root.RGCrmCore;
      var metrics = (core && core.computeProblemsPer100Bookings)
        ? core.computeProblemsPer100Bookings(resItems || [], prbItems || [])
        : { overall: { totalBookings: 0, problemsCount: 0, openProblemsCount: 0, resolvedProblemsCount: 0, ratePer100: 0, severity: 'normal' }, byCompany: [], byBranch: [] };
      var isEn = ctx.lang === 'en';
      var ov = metrics.overall;
      host.innerHTML =
        '<div class="chart-card-head">' +
          '<div>' +
            '<h3 class="chart-card-title">' + (isEn ? 'Problems per 100 Bookings (Company & Branch)' : 'مؤشر نسبة المشكلات لكل 100 حجز (حسب الشركة والفرع)') + '</h3>' +
            '<div class="cell-sub">' + (isEn ? 'Overall rate: ' : 'المعدل الإجمالي: ') + '<strong class="tabular-nums">' + ov.ratePer100 + '</strong> ' + (isEn ? 'problems / 100 bookings' : 'مشكلة / 100 حجز') + ' · <span class="tabular-nums">' + ov.problemsCount + ' / ' + ov.totalBookings + '</span></div>' +
          '</div>' +
          '<span class="rg-rate-badge is-' + ov.severity + ' tabular-nums">' + ov.ratePer100 + ' / 100</span>' +
        '</div>' +
        '<div class="rg-rate-split-grid">' +
          '<div class="rg-rate-panel">' +
            '<h4 class="rg-rate-panel-title">' + (isEn ? 'By Company' : 'تحليل الشركات (لكل 100 حجز)') + '</h4>' +
            (metrics.byCompany.length === 0
              ? '<div class="empty-state" style="padding:12px;">لا توجد بيانات متاحة.</div>'
              : '<div class="table-wrap"><table class="data-table"><thead><tr><th>الشركة</th><th>الحجوزات</th><th>المشكلات</th><th>مفتوحة</th><th>محلولة</th><th>النسبة / 100</th></tr></thead><tbody>' +
                  metrics.byCompany.map(function (c) {
                    return '<tr><td><strong>' + c.companyName + '</strong></td><td class="tabular-nums">' + c.totalBookings + '</td><td class="tabular-nums">' + c.problemsCount + '</td><td class="tabular-nums">' + c.openProblemsCount + '</td><td class="tabular-nums">' + c.resolvedProblemsCount + '</td><td><span class="rg-rate-badge is-' + c.severity + ' tabular-nums">' + c.ratePer100 + '</span></td></tr>';
                  }).join('') +
                '</tbody></table></div>') +
          '</div>' +
          '<div class="rg-rate-panel">' +
            '<h4 class="rg-rate-panel-title">' + (isEn ? 'By Branch' : 'تحليل الفروع (لكل 100 حجز)') + '</h4>' +
            (metrics.byBranch.length === 0
              ? '<div class="empty-state" style="padding:12px;">لا توجد بيانات متاحة.</div>'
              : '<div class="table-wrap"><table class="data-table"><thead><tr><th>الفرع</th><th>الشركة</th><th>الحجوزات</th><th>المشكلات</th><th>النسبة / 100</th></tr></thead><tbody>' +
                  metrics.byBranch.map(function (b) {
                    return '<tr><td><strong>' + b.branchName + '</strong></td><td>' + b.companyName + '</td><td class="tabular-nums">' + b.totalBookings + '</td><td class="tabular-nums">' + b.problemsCount + '</td><td><span class="rg-rate-badge is-' + b.severity + ' tabular-nums">' + b.ratePer100 + '</span></td></tr>';
                  }).join('') +
                '</tbody></table></div>') +
          '</div>' +
        '</div>';
    }

    async function loadReportHeatmap(preloadedReservations) {
      var hmHost = document.getElementById('rep-peak-heatmap');
      var ratesHost = document.getElementById('rep-problem-rates-card');
      if (!hmHost && !ratesHost) return;
      try {
        var rParams = {
          page: 1,
          pageSize: 200,
          dateFrom: document.getElementById('rep-from') ? document.getElementById('rep-from').value : (state.dateFrom || ''),
          dateTo: document.getElementById('rep-to') ? document.getElementById('rep-to').value : (state.dateTo || ''),
          employeeId: document.getElementById('rep-emp') ? document.getElementById('rep-emp').value : (state.employeeId || ''),
          company: document.getElementById('rep-company') ? document.getElementById('rep-company').value : (state.company || ''),
          branch: document.getElementById('rep-branch') ? document.getElementById('rep-branch').value : (state.branch || ''),
          silentRefresh: true
        };
        var pParams = {
          employeeId: rParams.employeeId,
          silentRefresh: true
        };
        var canReuseRows = Array.isArray(preloadedReservations);
        var [resR, prbR] = await Promise.all([
          canReuseRows ? Promise.resolve(null) : root.RGApi.callApi('getReservations', rParams),
          root.RGApi.callApi('getProblems', pParams)
        ]);
        if (hmHost && !hmHost.isConnected) return;
        var resItems = canReuseRows
          ? preloadedReservations
          : ((resR && resR.success && resR.data && Array.isArray(resR.data.items)) ? resR.data.items : []);
        var prbItems = (prbR && prbR.success && prbR.data && Array.isArray(prbR.data.items)) ? prbR.data.items : [];
        if (hmHost && root.RGDashboard && root.RGDashboard.renderPeakHoursHeatmap) {
          root.RGDashboard.renderPeakHoursHeatmap(hmHost, resItems, prbItems, {
            lang: ctx.lang,
            timeFormat: ctx.getTimeFormat ? ctx.getTimeFormat() : undefined
          });
        }
        renderProblemRatesSection(resItems, prbItems);
      } catch (_e) {}
    }

    var repRunBtn = document.getElementById('rep-run-btn');
    repRunBtn.addEventListener('click', function () {
      if (root.RGCrmDatePicker && root.RGCrmDatePicker.validateContainerDates) {
        var rCheck = root.RGCrmDatePicker.validateContainerDates(container);
        if (!rCheck.valid) {
          ctx.toast(rCheck.message || 'يرجى التحقق من صحة تواريخ التقرير.', true);
          return;
        }
      }
      state.dateFrom = (document.getElementById('rep-from') && document.getElementById('rep-from').value) || '';
      state.dateTo = (document.getElementById('rep-to') && document.getElementById('rep-to').value) || '';
      state.employeeId = (document.getElementById('rep-emp') && document.getElementById('rep-emp').value) || '';
      state.company = (document.getElementById('rep-company') && document.getElementById('rep-company').value) || '';
      state.branch = (document.getElementById('rep-branch') && document.getElementById('rep-branch').value) || '';
      if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
      var runFlow = async function () {
        await loadPreview(false);
        loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
      };
      if (ctx.withActionLock) {
        ctx.withActionLock(repRunBtn, 'reports:run', runFlow);
      } else {
        runFlow();
      }
    });

    function formatPeriodText(dFrom, dTo, isEnR) {
      if (dFrom && dTo) return dFrom + ' → ' + dTo;
      if (dFrom) return (isEnR ? 'From ' : 'من ') + dFrom;
      if (dTo) return (isEnR ? 'Until ' : 'حتى ') + dTo;
      return isEnR ? 'All Dates' : 'جميع التواريخ';
    }

    function buildReportsFilterSummary(isEnR) {
      var parts = [];
      if (state.company) parts.push((isEnR ? 'Company: ' : 'الشركة: ') + state.company);
      if (state.branch) parts.push((isEnR ? 'Branch: ' : 'الفرع: ') + state.branch);
      if (state.employeeId) {
        var matchedEmp = employees.find(function (e) { return e && e.id === state.employeeId; });
        parts.push((isEnR ? 'Employee: ' : 'الموظف: ') + (matchedEmp ? matchedEmp.name : state.employeeId));
      }
      return parts.join(' · ');
    }

    async function triggerReportPdfStudio() {
      var coreR = root.RGCrmCore;
      var isEnR = ctx.lang === 'en';
      var repTitleLabel = getReportLabel(state.reportType, ctx.lang);
      var rowsSnap = Array.isArray(state.rows) ? state.rows.slice() : [];
      var activeCols = getSafeReportColumns(state.reportType, rowsSnap);
      var userNow = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
      var chartImgs = [];
      var ch1 = captureChartForPdf(document.getElementById('report-chart-primary'), isEnR ? 'Report Distribution' : 'توزيع بيانات التقرير', {});
      var ch2 = captureChartForPdf(document.getElementById('report-chart-secondary'), isEnR ? 'Distribution by Company / Priority' : 'التوزيع حسب الشركة / الأولوية', {});
      if (ch1) chartImgs.push(ch1);
      if (ch2) chartImgs.push(ch2);

      var scopeKey = 'reports_' + state.reportType;
      var pdfTitle = isEnR ? (repTitleLabel + ' Report — Rental Gate') : ('تقرير ' + repTitleLabel + ' — Rental Gate');
      var pdfFile = 'rental-gate-' + state.reportType + '.pdf';

      try {
        var fuSections = [];
        if (state.reportType !== 'followups_log') {
          var fuRes = await root.RGApi.callApi('getTeamFollowUps', {
            employeeId: state.employeeId || '',
            dateFrom: state.dateFrom || '',
            dateTo: state.dateTo || '',
            silentRefresh: true
          });
          if (fuRes && fuRes.success && fuRes.data && Array.isArray(fuRes.data.items) && fuRes.data.items.length) {
            fuSections.push({
              title: (isEnR ? 'Recent Follow-Ups & Notes (' : 'أحدث المتابعات والملاحظات (') + Math.min(20, fuRes.data.items.length) + ')',
              isNotes: true,
              lines: fuRes.data.items.slice(0, 20).map(function (f) {
                var d = (coreR && coreR.formatDisplayDate) ? coreR.formatDisplayDate(f.followUpDate) : f.followUpDate;
                return d + ' | ' + f.reservationNumber + ' | ' + f.employeeName + ' [' + f.status + ']: ' + f.action + (f.notes ? ('\n' + f.notes) : '');
              })
            });
          }
        }
        await openPdfStudio({
          ctx: ctx,
          title: pdfTitle,
          filename: pdfFile,
          scopeKey: scopeKey,
          availableColumns: activeCols,
          summaryItems: [
            { label: isEnR ? 'Report Type' : 'نوع التقرير', value: repTitleLabel },
            { label: isEnR ? 'Records Count' : 'عدد السجلات', value: rowsSnap.length },
            { label: isEnR ? 'Company Filter' : 'الشركة', value: state.company || (isEnR ? 'All' : 'الكل') },
            { label: isEnR ? 'Branch Filter' : 'الفرع', value: state.branch || (isEnR ? 'All' : 'الكل') }
          ],
          columns: activeCols,
          rows: rowsSnap,
          extraSections: fuSections,
          chartImages: chartImgs,
          exporterName: userNow ? userNow.name : ''
        });
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        ctx.toast((err && err.message) || (isEnR ? 'Failed to open PDF preview.' : 'تعذر فتح معاينة PDF.'), true);
      }
    }

    async function triggerReportExcelExport() {
      var coreR = root.RGCrmCore;
      var isEnR = ctx.lang === 'en';
      var repTitleLabel = getReportLabel(state.reportType, ctx.lang);
      var dFrom = (document.getElementById('rep-from') && document.getElementById('rep-from').value) || state.dateFrom || '';
      var dTo = (document.getElementById('rep-to') && document.getElementById('rep-to').value) || state.dateTo || '';
      var empFilter = (document.getElementById('rep-emp') && document.getElementById('rep-emp').value) || state.employeeId || '';
      var compFilter = (document.getElementById('rep-company') && document.getElementById('rep-company').value) || state.company || '';
      var brFilter = (document.getElementById('rep-branch') && document.getElementById('rep-branch').value) || state.branch || '';

      var rows = Array.isArray(state.rows) && state.rows.length > 0 ? state.rows.slice() : null;
      if (!rows) {
        var rExp = await root.RGApi.callApi('getReports', {
          reportType: state.reportType,
          dateFrom: dFrom,
          dateTo: dTo,
          company: compFilter,
          branch: brFilter,
          employeeId: empFilter,
          logExport: true
        });
        rows = (rExp && rExp.success && rExp.data && Array.isArray(rExp.data.rows)) ? rExp.data.rows : [];
      }
      var headers = getSafeReportColumns(state.reportType, rows);
      var periodStr = formatPeriodText(dFrom, dTo, isEnR);
      var filtersStr = buildReportsFilterSummary(isEnR);
      var reportTitleFull = isEnR ? (repTitleLabel + ' Report') : ('تقرير ' + repTitleLabel);

      var sheets = [{
        name: repTitleLabel,
        title: reportTitleFull,
        periodText: periodStr,
        filtersText: filtersStr,
        headers: headers,
        rows: rows
      }];

      if (state.reportType !== 'followups_log') {
        var fuRes = await root.RGApi.callApi('getTeamFollowUps', {
          employeeId: empFilter || '',
          dateFrom: dFrom || '',
          dateTo: dTo || '',
          silentRefresh: true
        });
        if (fuRes && fuRes.success && fuRes.data && Array.isArray(fuRes.data.items) && fuRes.data.items.length) {
          var fuHeaders = (coreR && coreR.getReportColumns)
            ? coreR.getReportColumns('followups_log', fuRes.data.items)
            : [
                { key: 'reservationNumber', label: isEnR ? 'Booking #' : 'رقم الحجز', formatType: 'ltr' },
                { key: 'customerName', label: isEnR ? 'Customer' : 'العميل' },
                { key: 'employeeName', label: isEnR ? 'Employee' : 'الموظف' },
                { key: 'status', label: isEnR ? 'Status' : 'الحالة' },
                { key: 'action', label: isEnR ? 'Action' : 'الإجراء' },
                { key: 'notes', label: isEnR ? 'Notes' : 'الملاحظات' },
                { key: 'followUpDate', label: isEnR ? 'Date' : 'التاريخ', formatType: 'date' },
                { key: 'followUpTime', label: isEnR ? 'Time' : 'الوقت', formatType: 'time' }
              ];
          sheets.push({
            name: isEnR ? 'Follow-Ups Log' : 'سجل المتابعات',
            title: isEnR ? 'Team Follow-Ups Log' : 'سجل متابعات الفريق',
            periodText: periodStr,
            filtersText: filtersStr,
            headers: fuHeaders,
            rows: fuRes.data.items
          });
        }
      }

      var xlMeta = await exportExcelWorkbook(sheets, 'rental-gate-' + state.reportType + '.xlsx', {
        lang: ctx.lang,
        title: reportTitleFull,
        periodText: periodStr,
        filtersText: filtersStr
      });
      if (xlMeta && xlMeta.studioOpened) return;
      ctx.toast(isEnR ? 'Report exported to Excel successfully.' : 'تم تصدير التقرير إلى ملف Excel بنجاح.');
    }

    var repExportWrap = document.getElementById('rep-export-wrap');
    if (repExportWrap && root.RGExportMenu) {
      root.RGExportMenu.bind(repExportWrap, {
        onPdf: function (triggerBtn) {
          if (ctx.withActionLock) {
            return ctx.withActionLock(triggerBtn, 'reports:pdfStudio', triggerReportPdfStudio);
          }
          return triggerReportPdfStudio();
        },
        onExcel: function (triggerBtn) {
          if (ctx.withActionLock) {
            return ctx.withActionLock(triggerBtn, 'reports:exportExcel', triggerReportExcelExport);
          }
          return triggerReportExcelExport();
        },
        onError: function (err) {
          ctx.toast((err && err.message) || (ctx.lang === 'en' ? 'Export failed.' : 'تعذر تنفيذ التصدير.'), true);
        }
      });
    }

    var repPdfStudioBtn = document.getElementById('btn-rep-pdf-studio');
    if (repPdfStudioBtn) {
      repPdfStudioBtn.addEventListener('click', function () {
        if (ctx.withActionLock) ctx.withActionLock(repPdfStudioBtn, 'reports:pdfStudio', triggerReportPdfStudio);
        else triggerReportPdfStudio();
      });
    }

    var shiftHandoverBtn = document.getElementById('btn-shift-handover-modal');
    if (shiftHandoverBtn && root.RGHandover) {
      shiftHandoverBtn.addEventListener('click', function () {
        root.RGHandover.openHandoverModal(ctx);
      });
    }

    function scheduleRepRefreshWhenIdle(rOpts) {
      var activeEl = document.activeElement;
      if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
        if (!container._rgPendingRepDelta) {
          container._rgPendingRepDelta = true;
          container.addEventListener('focusout', function onBlurRepDelta() {
            setTimeout(function () {
              if (!container || !container.isConnected) return;
              var curAct = document.activeElement;
              if (curAct && container.contains(curAct) && /^(INPUT|TEXTAREA|SELECT)$/.test(curAct.tagName)) {
                container.addEventListener('focusout', onBlurRepDelta, { once: true });
                return;
              }
              container._rgPendingRepDelta = false;
              loadPreview(false, rOpts || { silentRefresh: true, forceRefresh: true }).then(function () {
                loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
              }).catch(function () {});
            }, 120);
          }, { once: true });
        }
        return Promise.resolve();
      }
      return loadPreview(false, rOpts || { silentRefresh: true, forceRefresh: true }).then(function () {
        return loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
      });
    }

    container._rgRefreshDataOnly = async function (refreshOpts) {
      var rOpts = refreshOpts || {};
      if (!rOpts.manual) {
        var activeEl = document.activeElement;
        if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
          return scheduleRepRefreshWhenIdle({ silentRefresh: true, forceRefresh: true });
        }
      }
      await loadPreview(false, {
        silentRefresh: rOpts.silent !== false,
        forceRefresh: Boolean(rOpts.forceRefresh),
        prefetchedData: rOpts.prefetchedData
      });
      loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
    };

    if (!container._rgRepDeltaBound) {
      container._rgRepDeltaBound = true;
      var onRepDelta = function (ev) {
        if (!container || !container.isConnected) {
          document.removeEventListener('rg:deltasync', onRepDelta);
          return;
        }
        var d = (ev && ev.detail) || {};
        var relevant = Boolean(
          (Array.isArray(d.changedReservations) && d.changedReservations.length > 0) ||
          (Array.isArray(d.deletedReservationIds) && d.deletedReservationIds.length > 0) ||
          (Array.isArray(d.changedFollowUps) && d.changedFollowUps.length > 0) ||
          (Array.isArray(d.changedProblems) && d.changedProblems.length > 0) ||
          (Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0) ||
          (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) ||
          Boolean(d.deletedAllReservationsBefore) ||
          Boolean(d.changedSettings)
        );
        if (!relevant) return;
        scheduleRepRefreshWhenIdle({ silentRefresh: true, forceRefresh: true }).catch(function () {});
      };
      document.addEventListener('rg:deltasync', onRepDelta);
    }

    await loadPreview(false);
    loadReportHeatmap(state.reportType === 'all_reservations' ? state.rows : null);
  }

  function openExportConfigModal(ctx, state, employees, facets) {
    var modalRoot = document.getElementById('modal-root');
    var core = root.RGCrmCore;
    var isEn = ctx.lang === 'en';
    var activeCols = (core && core.getReportColumns)
      ? core.getReportColumns(state.reportType, state.rows)
      : RESERVATION_COLUMNS;
    var defaultSelectedKeys = activeCols.slice(0, Math.min(10, activeCols.length)).map(function (c) { return c.key; });

    var curEmpFilter = (document.getElementById('rep-emp') ? document.getElementById('rep-emp').value : '') || state.employeeId || '';
    var curFromFilter = (document.getElementById('rep-from') ? document.getElementById('rep-from').value : '') || state.dateFrom || '';
    var curToFilter = (document.getElementById('rep-to') ? document.getElementById('rep-to').value : '') || state.dateTo || '';
    var curCompFilter = (document.getElementById('rep-company') ? document.getElementById('rep-company').value : '') || state.company || '';
    var curBranchFilter = (document.getElementById('rep-branch') ? document.getElementById('rep-branch').value : '') || state.branch || '';
    var reportTitleAr = getReportLabel(state.reportType, ctx.lang);

    var sheetCountOptions = '';
    for (var sNum = 1; sNum <= 10; sNum++) {
      var sLabel = sNum === 1
        ? '1 ورقة (أقصى ضغط - دمج كامل)'
        : (sNum === 2 ? '2 ورقتان' : (sNum + ' ورقات' + (sNum === 10 ? ' (الحد الأقصى للضغط)' : '')));
      sheetCountOptions += '<option value="' + sNum + '"' + (sNum === 1 ? ' selected' : '') + '>' + sLabel + '</option>';
    }

    var pdfScopeKey = 'reports_' + state.reportType;
    var initialPdfSettings = (root.RGPdfControls && root.RGPdfControls.createDefaultState)
      ? root.RGPdfControls.createDefaultState({ paperSize: 'a4', orientation: 'landscape' }, pdfScopeKey)
      : { targetPages: 3, preset: 'balanced', optimizeFileSize: true, quality: 'balanced', paperSize: 'a4', orientation: 'landscape' };

    var initRows = Array.isArray(state.rows) ? state.rows : [];
    var initStats = {
      rowCount: initRows.length,
      columnCount: defaultSelectedKeys.length || 6,
      kpiCount: 2,
      wideSummaryCount: 0,
      extraSectionsCount: state.reportType !== 'followups_log' ? 1 : 0,
      extraLinesCount: state.reportType !== 'followups_log' ? 12 : 0,
      chartCount: 2
    };

    var advancedModalExtras =
      '<div class="rg-pdf-adv-section">' +
        '<div class="form-grid-2">' +
          '<div class="form-group"><label class="form-label" for="exp-title">' + (isEn ? 'Report Title' : 'عنوان التقرير') + '</label><input class="input" id="exp-title" value="' + (isEn ? (reportTitleAr + ' Report — Rental Gate') : ('تقرير ' + reportTitleAr + ' — Rental Gate')) + '"></div>' +
          '<div class="form-group"><label class="form-label" for="exp-emp">' + (isEn ? 'Employee' : 'الموظف') + '</label><select class="select" id="exp-emp"><option value="">' + (isEn ? 'All' : 'الكل') + '</option>' +
            employees.map(function (e) { return '<option value="' + e.id + '"' + (curEmpFilter === e.id ? ' selected' : '') + '>' + e.name + '</option>'; }).join('') +
          '</select></div>' +
          '<div class="form-group"><label class="form-label" for="exp-status">' + (isEn ? 'Status' : 'الحالة') + '</label><select class="select" id="exp-status"><option value="">' + (isEn ? 'All' : 'الكل') + '</option>' +
            (root.RGCrmCore.WORKFLOW_STATUS_OPTIONS || root.RGCrmCore.FOLLOWUP_STATUSES).map(function (s) { return '<option value="' + s + '">' + s + '</option>'; }).join('') +
          '</select></div>' +
          '<div class="form-group"><label class="form-label" for="exp-prio">' + (isEn ? 'Priority' : 'الأولوية') + '</label><select class="select" id="exp-prio"><option value="">' + (isEn ? 'All' : 'الكل') + '</option>' +
            root.RGCrmCore.PROBLEM_PRIORITIES.map(function (p) { return '<option value="' + p + '">' + p + '</option>'; }).join('') +
          '</select></div>' +
        '</div>' +
        '<div class="checkbox-grid" style="margin-bottom:10px;">' +
          '<label class="checkbox-item"><input type="checkbox" id="exp-inc-notes" checked> ' + (isEn ? 'Include Notes' : 'تضمين الملاحظات') + '</label>' +
          '<label class="checkbox-item"><input type="checkbox" id="exp-inc-fu" checked> ' + (isEn ? 'Include Follow-ups' : 'تضمين سجل المتابعات') + '</label>' +
          '<label class="checkbox-item"><input type="checkbox" id="exp-inc-charts" checked> ' + (isEn ? 'Include Charts' : 'تضمين الرسوم البيانية') + '</label>' +
        '</div>' +
        '<div class="glass-subcard" style="padding:12px;">' +
          '<label class="checkbox-item" style="font-weight:700;">' +
            '<input type="checkbox" id="exp-excel-compress"> ' + (isEn ? 'Enable Excel multi-sheet packing (optional)' : 'تفعيل ضغط بيانات Excel وتوزيعها في أوراق محددة (اختياري)') +
          '</label>' +
          '<div id="exp-excel-compress-opts" class="hidden" style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<label class="form-label" for="exp-excel-sheets" style="margin:0;">' + (isEn ? 'Max Sheets (1–10):' : 'الحد الأقصى للأوراق (من 1 إلى 10 ورقات):') + '</label>' +
            '<select class="select" id="exp-excel-sheets" style="max-width:260px;">' + sheetCountOptions + '</select>' +
          '</div>' +
        '</div>' +
      '</div>';

    var pdfControlsHtml = (root.RGPdfControls && root.RGPdfControls.renderPanelHtml)
      ? root.RGPdfControls.renderPanelHtml({
          mode: 'modal',
          idPrefix: 'rg-rep-pdfc',
          lang: ctx.lang,
          settings: initialPdfSettings,
          columns: activeCols,
          scopeKey: pdfScopeKey,
          contentStats: initStats,
          advancedExtraHtml: advancedModalExtras
        })
      : advancedModalExtras;

    var repUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var canModalExcel = !core || !core.canUserUseActionButton || core.canUserUseActionButton(repUser, 'act_export_excel');
    var canModalPdf = !core || !core.canUserUseActionButton || core.canUserUseActionButton(repUser, 'act_export_pdf');

    modalRoot.innerHTML =
      '<div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="export-modal-title">' +
        '<div class="modal-panel modal-panel-wide">' +
          '<div class="modal-header">' +
            '<h3 class="modal-title" id="export-modal-title">' + (isEn ? 'Export & PDF Studio — ' : 'إعدادات التقرير وتصدير PDF — ') + reportTitleAr + '</h3>' +
            '<button type="button" class="btn btn-sm" id="exp-close">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
          '</div>' +
          pdfControlsHtml +
          '<div class="modal-footer">' +
            (canModalExcel ? '<button type="button" class="btn" id="exp-excel-btn">' + (isEn ? 'Export Excel (.xlsx)' : 'تصدير Excel (.xlsx)') + '</button>' : '') +
            (canModalPdf ? '<button type="button" class="btn" id="exp-pdf-download-btn">' + (isEn ? 'Download PDF' : 'تحميل PDF') + '</button>' : '') +
            (canModalPdf ? '<button type="button" class="btn btn-primary" id="exp-pdf-btn">' + (isEn ? 'Preview PDF' : 'معاينة PDF') + '</button>' : '') +
          '</div>' +
        '</div>' +
      '</div>';

    var pdfPanelEl = document.getElementById('rg-rep-pdfc');
    var pdfCtrl = (root.RGPdfControls && pdfPanelEl)
      ? root.RGPdfControls.mount(pdfPanelEl, {
          lang: ctx.lang,
          initialSettings: initialPdfSettings,
          columns: activeCols,
          scopeKey: pdfScopeKey,
          contentStats: initStats
        })
      : null;

    function refreshEstimatedStatsFromModal() {
      if (!pdfCtrl) return;
      var curSettings = pdfCtrl.getSettings();
      var chosenCount = (Array.isArray(curSettings.selectedColumns) && curSettings.selectedColumns.length)
        ? curSettings.selectedColumns.length
        : (activeCols.length || 6);
      var incCharts = document.getElementById('exp-inc-charts') ? document.getElementById('exp-inc-charts').checked : true;
      var incFu = document.getElementById('exp-inc-fu') ? document.getElementById('exp-inc-fu').checked : true;
      pdfCtrl.setContentStats({
        rowCount: (state.rows || []).length,
        columnCount: chosenCount,
        kpiCount: 2,
        wideSummaryCount: 0,
        extraSectionsCount: (incFu && state.reportType !== 'followups_log') ? 1 : 0,
        extraLinesCount: (incFu && state.reportType !== 'followups_log') ? 12 : 0,
        chartCount: incCharts ? 2 : 0
      });
    }

    modalRoot.querySelectorAll('#exp-inc-notes, #exp-inc-fu, #exp-inc-charts').forEach(function (el) {
      el.addEventListener('change', refreshEstimatedStatsFromModal);
    });

    var compressChk = document.getElementById('exp-excel-compress');
    var compressOptsEl = document.getElementById('exp-excel-compress-opts');
    if (compressChk && compressOptsEl) {
      compressOptsEl.style.display = 'none';
      compressChk.addEventListener('change', function () {
        compressOptsEl.classList.toggle('hidden', !compressChk.checked);
        compressOptsEl.style.display = compressChk.checked ? 'flex' : 'none';
      });
    }

    document.getElementById('exp-close').addEventListener('click', function () { modalRoot.innerHTML = ''; });

    async function collectExportRows() {
      var res = await root.RGApi.callApi('getReports', {
        reportType: state.reportType,
        dateFrom: curFromFilter,
        dateTo: curToFilter,
        company: curCompFilter,
        branch: curBranchFilter,
        status: document.getElementById('exp-status').value,
        priority: document.getElementById('exp-prio').value,
        employeeId: document.getElementById('exp-emp').value,
        logExport: true
      });
      return (res.success && res.data.rows) || state.rows || [];
    }

    function getSelectedHeaders(rows, includeNotes, ctrlSettings) {
      var schemaCols = (core && core.getReportColumns)
        ? core.getReportColumns(state.reportType, rows)
        : RESERVATION_COLUMNS;
      var curSt = ctrlSettings || (pdfCtrl ? pdfCtrl.getSettings() : initialPdfSettings);
      var filteredByNotes = schemaCols.filter(function (c) {
        return includeNotes || (c.key !== 'notes' && c.key !== 'lastUpdateText');
      });
      if (core && typeof core.applyPdfColumnSelectionAndOrder === 'function') {
        return core.applyPdfColumnSelectionAndOrder(
          filteredByNotes,
          curSt.selectedColumns,
          curSt.columnOrder,
          curSt.autoColumnWidths ? null : curSt.columnWidths
        );
      }
      return filteredByNotes;
    }

    var expExcelBtn = document.getElementById('exp-excel-btn');
    if (expExcelBtn) expExcelBtn.addEventListener('click', function () {
      var runExcel = async function () {
        try {
          var incNotes = document.getElementById('exp-inc-notes').checked;
          var incFu = document.getElementById('exp-inc-fu').checked;
          var compressEnabled = Boolean(document.getElementById('exp-excel-compress').checked);
          var targetSheets = Number(document.getElementById('exp-excel-sheets').value || 1);

          var rows = await collectExportRows();
          var headers = getSelectedHeaders(rows, incNotes);
          var sheets = [{ name: reportTitleAr, headers: headers, rows: rows }];
          if (incFu && state.reportType !== 'followups_log') {
            var expEmpValX = (document.getElementById('exp-emp') || {}).value || '';
            var fuRes = await root.RGApi.callApi('getTeamFollowUps', {
              employeeId: expEmpValX || state.employeeId || '',
              dateFrom: state.dateFrom || '',
              dateTo: state.dateTo || ''
            });
            if (fuRes.success && fuRes.data.items.length) {
              var fuHeaders = (core && core.getReportColumns)
                ? core.getReportColumns('followups_log', fuRes.data.items).filter(function (c) {
                    return incNotes || c.key !== 'notes';
                  })
                : [
                    { key: 'reservationNumber', label: 'رقم الحجز' },
                    { key: 'employeeName', label: 'الموظف' },
                    { key: 'status', label: 'الحالة' },
                    { key: 'action', label: 'الإجراء' },
                    { key: 'followUpDate', label: 'التاريخ' },
                    { key: 'followUpTime', label: 'الوقت' }
                  ];
              sheets.push({
                name: 'سجل المتابعات',
                headers: fuHeaders,
                rows: fuRes.data.items
              });
            }
          }
          var resMeta = await exportExcelWorkbook(sheets, 'rental-gate-' + state.reportType + '.xlsx', {
            compressEnabled: compressEnabled,
            targetSheets: targetSheets
          });
          ctx.toast(compressEnabled
            ? ('تم تصدير Excel مضغوط في ' + resMeta.sheetCount + ' ورقات بنجاح.')
            : 'تم تصدير ملف Excel بنجاح.');
          modalRoot.innerHTML = '';
        } catch (err) {
          ctx.toast((err && err.message) || 'تعذر تصدير ملف Excel.', true);
        }
      };
      if (ctx.withActionLock) {
        ctx.withActionLock(expExcelBtn, 'reports:exportExcel', runExcel);
      } else {
        expExcelBtn.disabled = true;
        runExcel().finally(function () { expExcelBtn.disabled = false; });
      }
    });

    function createReportPdfSnapshot() {
      var baseSettings = pdfCtrl ? pdfCtrl.getSettings() : initialPdfSettings;
      var pdfTitle = document.getElementById('exp-title').value || ('تقرير ' + reportTitleAr);
      var incNotes = document.getElementById('exp-inc-notes').checked;
      var incFu = document.getElementById('exp-inc-fu').checked;
      var incCharts = document.getElementById('exp-inc-charts').checked;
      var empFilterVal = document.getElementById('exp-emp').value;
      var pdfFilename = 'rental-gate-' + state.reportType + '.pdf';

      var cachedRowsPromise = null;
      var cachedFuPromise = null;
      var cachedChartImgs = null;

      function getCachedChartImages(qualityProfile) {
        if (!incCharts) return [];
        if (cachedChartImgs) return cachedChartImgs;
        var capOpts = {
          quality: qualityProfile && qualityProfile.chartCaptureQuality ? qualityProfile.chartCaptureQuality : 0.85,
          maxWidth: qualityProfile && qualityProfile.chartCaptureMaxW ? qualityProfile.chartCaptureMaxW : 960
        };
        var list = [];
        var img1 = captureChartForPdf(document.getElementById('report-chart-primary'), isEn ? 'Report Distribution' : 'توزيع بيانات التقرير', capOpts);
        var img2 = captureChartForPdf(document.getElementById('report-chart-secondary'), isEn ? 'Distribution by Company / Priority' : 'التوزيع حسب الشركة / الأولوية', capOpts);
        if (img1) list.push(img1);
        if (img2) list.push(img2);
        cachedChartImgs = list;
        return list;
      }

      async function resolveDataset() {
        if (!cachedRowsPromise) cachedRowsPromise = collectExportRows();
        var rows = await cachedRowsPromise;
        var extraSections = [];
        if (incFu && state.reportType !== 'followups_log') {
          if (!cachedFuPromise) {
            cachedFuPromise = root.RGApi.callApi('getTeamFollowUps', {
              employeeId: empFilterVal || state.employeeId || '',
              dateFrom: state.dateFrom || '',
              dateTo: state.dateTo || ''
            });
          }
          var fuRes = await cachedFuPromise;
          if (fuRes.success && Array.isArray(fuRes.data.items) && fuRes.data.items.length) {
            extraSections.push({
              title: (isEn ? 'Recent Follow-Ups (' : 'أحدث المتابعات المسجلة (') + Math.min(25, fuRes.data.items.length) + (isEn ? ' of ' : ' من ') + fuRes.data.items.length + ')',
              isNotes: true,
              lines: fuRes.data.items.slice(0, 25).map(function (f) {
                var d = (core && core.formatDisplayDate) ? core.formatDisplayDate(f.followUpDate) : f.followUpDate;
                return d + ' | ' + f.reservationNumber + ' | ' + f.employeeName + ' [' + f.status + ']: ' + f.action + (incNotes && f.notes ? ('\n' + f.notes) : '');
              })
            });
          }
        }
        return { rows: rows, extraSections: extraSections };
      }

      return {
        pdfTitle: pdfTitle,
        pdfFilename: pdfFilename,
        baseSettings: baseSettings,
        getContentStats: function (s) {
          var colsChosen = (s && Array.isArray(s.selectedColumns) && s.selectedColumns.length)
            ? s.selectedColumns.length
            : (activeCols.length || 6);
          return {
            rowCount: (state.rows || []).length,
            columnCount: colsChosen,
            kpiCount: 2,
            wideSummaryCount: 0,
            extraSectionsCount: (incFu && state.reportType !== 'followups_log') ? 1 : 0,
            extraLinesCount: (incFu && state.reportType !== 'followups_log') ? 12 : 0,
            chartCount: incCharts ? 2 : 0
          };
        },
        generate: async function (liveSettings, signal, previewMode) {
          var s = Object.assign({}, baseSettings, liveSettings || {});
          if (!incNotes) s.showNotes = false;
          var ds = await resolveDataset();
          throwIfAborted(signal);
          var headers = getSelectedHeaders(ds.rows, incNotes && s.showNotes !== false, s);
          var user = root.RGAuth.getUser();
          var qProf = (core && core.PDF_QUALITY_PROFILES && s.optimizeFileSize)
            ? (core.PDF_QUALITY_PROFILES[s.quality] || core.PDF_QUALITY_PROFILES.balanced)
            : (core && core.PDF_QUALITY_PROFILES ? core.PDF_QUALITY_PROFILES.unoptimized : null);
          var chartImgs = getCachedChartImages(qProf);

          return exportArabicPdfDocument(Object.assign({}, s, {
            title: pdfTitle,
            lang: ctx.lang,
            exporterName: user ? user.name : '',
            summaryItems: [
              { label: isEn ? 'Report Type' : 'نوع التقرير', value: reportTitleAr },
              { label: isEn ? 'Records' : 'عدد السجلات', value: ds.rows.length }
            ],
            columns: headers,
            rows: ds.rows,
            extraSections: ds.extraSections,
            chartImages: chartImgs,
            filename: pdfFilename,
            signal: signal,
            previewOnly: Boolean(previewMode)
          }));
        }
      };
    }

    var expPdfBtn = document.getElementById('exp-pdf-btn');
    if (expPdfBtn) {
      expPdfBtn.addEventListener('click', function () {
        var snap = createReportPdfSnapshot();
        var runPdf = async function () {
          try {
            if (root.RGPdfPreview && typeof root.RGPdfPreview.open === 'function') {
              await root.RGPdfPreview.open({
                title: snap.pdfTitle,
                filename: snap.pdfFilename,
                scopeKey: pdfScopeKey,
                availableColumns: activeCols,
                initialSettings: snap.baseSettings,
                getContentStats: snap.getContentStats,
                generatePdf: function (liveSettings, signal) {
                  return snap.generate(liveSettings, signal, true);
                },
                onSettingsChange: function (nextSettings) {
                  if (pdfCtrl) pdfCtrl.setSettings(nextSettings, true);
                },
                onDownloadToast: function (meta) {
                  var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
                  ctx.toast(isEn
                    ? ('Downloaded PDF (' + meta.pages + ' pages · ' + kb + ' KB).')
                    : ('تم تحميل ملف PDF (' + meta.pages + ' صفحة · ' + kb + ' KB).'));
                }
              });
            } else {
              var pdfMeta = await snap.generate(snap.baseSettings, null, false);
              var kb = Math.max(1, Math.round((pdfMeta.sizeBytes || 0) / 1024));
              ctx.toast('تم تصدير PDF (' + pdfMeta.pages + ' صفحة · ' + kb + ' KB).');
              modalRoot.innerHTML = '';
            }
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            ctx.toast((err && err.message) || 'تعذر تجهيز ملف PDF.', true);
          }
        };

        if (ctx.withActionLock) {
          ctx.withActionLock(expPdfBtn, 'reports:exportPdf', runPdf);
        } else {
          expPdfBtn.disabled = true;
          runPdf().finally(function () { expPdfBtn.disabled = false; });
        }
      });
    }

    var expPdfDlBtn = document.getElementById('exp-pdf-download-btn');
    if (expPdfDlBtn) {
      expPdfDlBtn.addEventListener('click', function () {
        var snap = createReportPdfSnapshot();
        var runDirectDl = async function () {
          try {
            var pdfMeta = await snap.generate(snap.baseSettings, null, false);
            var kb = Math.max(1, Math.round((pdfMeta.sizeBytes || 0) / 1024));
            ctx.toast(isEn
              ? ('Exported PDF (' + pdfMeta.pages + ' pages · ' + kb + ' KB).')
              : ('تم تصدير ملف PDF (' + pdfMeta.pages + ' صفحة · ' + kb + ' KB).'));
            modalRoot.innerHTML = '';
          } catch (err) {
            ctx.toast((err && err.message) || 'تعذر تصدير ملف PDF.', true);
          }
        };
        if (ctx.withActionLock) {
          ctx.withActionLock(expPdfDlBtn, 'reports:downloadPdf', runDirectDl);
        } else {
          expPdfDlBtn.disabled = true;
          runDirectDl().finally(function () { expPdfDlBtn.disabled = false; });
        }
      });
    }
  }

  async function openPdfStudio(cfg) {
    var opts = cfg || {};
    var ctx = opts.ctx || {};
    var lang = opts.lang || ctx.lang || (document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar');
    var isEn = lang === 'en';
    var user = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var coreR = root.RGCrmCore;
    if (coreR && typeof coreR.canUserUseActionButton === 'function' && user && !coreR.canUserUseActionButton(user, 'act_export_pdf')) {
      if (ctx.toast) ctx.toast(isEn ? 'You do not have permission to export PDF.' : 'ليست لديك صلاحية تصدير ملفات PDF.', true);
      return null;
    }

    var cols = Array.isArray(opts.availableColumns)
      ? opts.availableColumns
      : (Array.isArray(opts.columns) ? opts.columns : []);
    var rows = Array.isArray(opts.rows) ? opts.rows : [];
    var extraSections = Array.isArray(opts.extraSections) ? opts.extraSections : [];
    var summaryItems = Array.isArray(opts.summaryItems) ? opts.summaryItems : [];
    var chartImages = Array.isArray(opts.chartImages) ? opts.chartImages : [];
    var scopeKey = opts.scopeKey || '';
    var title = opts.title || (isEn ? 'RENTAL GATE CRM Report' : 'تقرير RENTAL GATE CRM');
    var filename = opts.filename || 'rental-gate-report.pdf';

    var initSettings = (root.RGPdfControls && root.RGPdfControls.createDefaultState)
      ? root.RGPdfControls.createDefaultState(opts.initialSettings, scopeKey)
      : Object.assign({ paperSize: 'a4', orientation: 'landscape' }, opts.initialSettings || {});

    var statsFn = typeof opts.getContentStats === 'function'
      ? opts.getContentStats
      : function (s) {
          var selLen = (s && Array.isArray(s.selectedColumns) && s.selectedColumns.length)
            ? s.selectedColumns.length
            : cols.length;
          return {
            rowCount: rows.length,
            columnCount: selLen,
            kpiCount: summaryItems.length,
            wideSummaryCount: 0,
            extraSectionsCount: extraSections.length,
            extraLinesCount: extraSections.reduce(function (sum, sec) {
              return sum + (Array.isArray(sec && sec.lines) ? sec.lines.length : 0);
            }, 0),
            chartCount: chartImages.length
          };
        };

    var buildDocConfig = function (liveSettings, signal, previewMode) {
      var merged = Object.assign({}, initSettings, liveSettings || {});
      return Object.assign({}, merged, {
        title: title,
        filename: filename,
        lang: lang,
        dir: isEn ? 'ltr' : 'rtl',
        exporterName: opts.exporterName || (user ? user.name : ''),
        summaryItems: summaryItems,
        columns: Array.isArray(opts.columns) ? opts.columns : cols,
        rows: rows,
        tables: Array.isArray(opts.tables) ? opts.tables : [],
        extraSections: extraSections,
        chartImages: chartImages,
        timeFormat: opts.timeFormat,
        signal: signal,
        previewOnly: Boolean(previewMode)
      });
    };

    if (root.RGPdfPreview && typeof root.RGPdfPreview.open === 'function') {
      return root.RGPdfPreview.open({
        title: title,
        filename: filename,
        scopeKey: scopeKey,
        availableColumns: cols,
        initialSettings: initSettings,
        getContentStats: statsFn,
        generatePdf: function (liveSettings, signal) {
          return exportArabicPdfDocument(buildDocConfig(liveSettings, signal, true));
        },
        onDownloadToast: function (meta) {
          var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
          if (ctx.toast) {
            ctx.toast(isEn
              ? ('Downloaded PDF (' + meta.pages + ' pages · ' + kb + ' KB).')
              : ('تم تحميل ملف PDF (' + meta.pages + ' صفحة · ' + kb + ' KB).'));
          }
        }
      });
    }

    var meta = await exportArabicPdfDocument(buildDocConfig(initSettings, null, false));
    var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
    if (ctx.toast) {
      ctx.toast(isEn
        ? ('Exported PDF (' + meta.pages + ' pages · ' + kb + ' KB).')
        : ('تم تصدير ملف PDF (' + meta.pages + ' صفحة · ' + kb + ' KB).'));
    }
    return meta;
  }

  function refreshTheme() {
    var viewEl = document.querySelector('#page-content .route-view');
    if (viewEl && typeof viewEl._rgRefreshReportCharts === 'function') {
      viewEl._rgRefreshReportCharts();
    }
  }

  root.RGReports = {
    render: render,
    refreshTheme: refreshTheme,
    destroyCharts: destroyCharts,
    ensureXlsxLoaded: ensureXlsxLoaded,
    readExcelWorkbookRows: readExcelWorkbookRows,
    exportExcelWorkbook: exportExcelWorkbook,
    exportArabicPdfDocument: exportArabicPdfDocument,
    openPdfStudio: openPdfStudio,
    captureChartForPdf: captureChartForPdf,
    RESERVATION_COLUMNS: RESERVATION_COLUMNS
  };
})(window);
