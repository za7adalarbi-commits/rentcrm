/**
 * RENTAL GATE CRM — Branded Excel Workbook Designer (ExcelJS)
 * Official Brand Identity: Red (#D9232A), Charcoal (#303030), White (#FFFFFF)
 * Shared by Browser Frontend & Node Unit Tests (UMD)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.RGExcelDesigner = factory(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (root) {
  'use strict';

  var BRAND = {
    nameAr: 'بوابة التأجير (Rental Gate)',
    nameEn: 'Rental Gate CRM',
    redHex: '#D9232A',
    charcoalHex: '#303030',
    whiteHex: '#FFFFFF',
    redArgb: 'FFD9232A',
    redDarkArgb: 'FFB81722',
    redSoftArgb: 'FFFDF2F2',
    charcoalArgb: 'FF303030',
    charcoalSubtleArgb: 'FF424242',
    whiteArgb: 'FFFFFFFF',
    zebraArgb: 'FFF8F9FA',
    summaryBgArgb: 'FFF4F5F7',
    borderLightArgb: 'FFDADDE2',
    borderHeaderDividerArgb: 'FF525252',
    textDarkArgb: 'FF1F2937',
    textMutedArgb: 'FF4B5563',
    fontFamily: 'Calibri'
  };

  function isNotesOrLongColumn(col) {
    if (!col) return false;
    var key = String(col.key || '');
    var label = String(col.label || '') + ' ' + String(col.labelEn || '');
    if (/^(notes|lastUpdateText|description|action|rejectionReason|cancellationReason|details|driverNotes|errorMessage|summaryText)$/i.test(key)) {
      return true;
    }
    return /ملاحظ|وصف|تحديث|سبب|إجراء|تفاصيل|note|desc|reason|detail|action|update/i.test(label);
  }

  function isLtrColumn(col) {
    if (!col) return false;
    if (col.formatType === 'ltr' || col.formatType === 'date' || col.formatType === 'datetime' || col.formatType === 'time' || col.formatType === 'number') {
      return true;
    }
    var key = String(col.key || '');
    return /number|phone|idnumber|date|time|at$|email|username|code|rank|count|amount|days|score|total|refund|duration/i.test(key);
  }

  function isSummableNumericColumn(col) {
    if (!col) return false;
    var key = String(col.key || '');
    if (/^(rank|id|reservationNumber|customerPhone|customerIdNumber|companyNumber|problemNumber|extensionNumber|year)$/i.test(key)) {
      return false;
    }
    if (col.summable === true) return true;
    if (col.summable === false) return false;
    if (col.formatType === 'number') return true;
    return /(amount|total|refund|price|cost|daysCount|extendDays|extensionsCount|followUpsCount|problemsCount|assignedReservations|followUps|closed|problemsResolved|reservationsCount|importedCount|updatedCount|score)/i.test(key);
  }

  function preserveMultilineText(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map(function (line) {
        return line.replace(/[ \t]+/g, ' ').trim();
      })
      .join('\n')
      .trim();
  }

  function resolveRawCellValue(col, row, lang, coreHelper, options) {
    if (!row || !col) return '';
    var opts = options || {};
    var raw = typeof col.value === 'function' ? col.value(row) : row[col.key];
    if (Array.isArray(raw)) {
      return raw.map(function (x) { return String(x === null || x === undefined ? '' : x).trim(); }).filter(Boolean).join('، ');
    }
    if (raw === undefined || raw === null || raw === '') return '';

    if (typeof raw === 'number' && isFinite(raw)) {
      return raw;
    }

    if (col.formatType === 'number') {
      var parsed = Number(String(raw).replace(/,/g, '').trim());
      if (String(raw).trim() !== '' && !isNaN(parsed) && isFinite(parsed)) {
        return parsed;
      }
    }

    if (typeof raw === 'boolean') {
      return raw ? (lang === 'en' ? 'Yes' : 'نعم') : (lang === 'en' ? 'No' : 'لا');
    }

    // Preserve explicit newlines for notes & long text fields instead of collapsing them
    if (typeof raw === 'string' && raw.indexOf('\n') !== -1 && (isNotesOrLongColumn(col) || col.preserveNewlines !== false)) {
      return preserveMultilineText(raw);
    }

    if (coreHelper && typeof coreHelper.formatReportCellValue === 'function') {
      var formatted = coreHelper.formatReportCellValue(col, row, lang, {
        keepNumber: true,
        emptyFallback: '',
        timeFormat: opts.timeFormat || '24h'
      });
      if (typeof formatted === 'number') return formatted;
      return formatted !== undefined && formatted !== null ? String(formatted) : '';
    }

    return preserveMultilineText(raw);
  }

  function formatExportTimestamp(isoOrDate, lang, timeFormat) {
    var d = isoOrDate ? new Date(isoOrDate) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    try {
      var fmt = new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'ar-SA-u-nu-latn', {
        timeZone: 'Asia/Riyadh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: timeFormat === '12h'
      });
      return fmt.format(d);
    } catch (_e) {
      return d.toISOString().replace('T', ' ').substring(0, 16);
    }
  }

  function sanitizeSheetTitle(rawTitle, idx, existingNames) {
    var base = String(rawTitle || ('Sheet_' + (idx + 1)))
      .replace(/[\\/?*\[\]:]/g, '-')
      .replace(/\s+/g, ' ')
      .trim() || ('Sheet_' + (idx + 1));
    var trimmed = base.substring(0, 31);
    var unique = trimmed;
    var suffix = 2;
    while (existingNames.indexOf(unique) !== -1) {
      var tail = '_' + suffix++;
      unique = trimmed.substring(0, Math.max(1, 31 - tail.length)) + tail;
    }
    return unique;
  }

  function estimateWrappedLineCount(text, colWidthChars) {
    if (text === null || text === undefined || text === '') return 1;
    var str = String(text);
    var safeWidth = Math.max(8, Number(colWidthChars || 14) - 2);
    // Arabic glyphs & Calibri bold headers occupy slightly more horizontal width
    var effectiveCharsPerLine = Math.max(6, Math.floor(safeWidth * 0.86));
    var lines = str.split('\n');
    var totalLines = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line) {
        totalLines += 1;
        continue;
      }
      totalLines += Math.max(1, Math.ceil(line.length / effectiveCharsPerLine));
    }
    return Math.max(1, totalLines);
  }

  function computeColumnWidth(col, headerLabel, dataRowsValues, colIndex) {
    var isNotes = isNotesOrLongColumn(col);
    var minW = isNotes ? 38 : (isLtrColumn(col) ? 14 : 13);
    var maxW = isNotes ? 62 : 36;

    var maxLineLen = String(headerLabel || '').length;
    var sampleLimit = Math.min(dataRowsValues.length, 400);
    for (var r = 0; r < sampleLimit; r++) {
      var cellVal = dataRowsValues[r][colIndex];
      if (cellVal === null || cellVal === undefined || cellVal === '') continue;
      var parts = String(cellVal).split('\n');
      for (var p = 0; p < parts.length; p++) {
        if (parts[p].length > maxLineLen) {
          maxLineLen = parts[p].length;
        }
      }
    }

    var w = maxLineLen + 5;
    if (w < minW) w = minW;
    if (w > maxW) w = maxW;
    return Math.round(w * 10) / 10;
  }

  function buildAutoSummaryItems(headers, typedRows, lang) {
    var isEn = lang === 'en';
    var items = [
      {
        label: isEn ? 'Total Records' : 'إجمالي السجلات',
        value: typedRows.length
      }
    ];
    for (var c = 0; c < headers.length; c++) {
      if (items.length >= 5) break;
      var col = headers[c];
      if (!isSummableNumericColumn(col)) continue;
      var sum = 0;
      var numericCount = 0;
      for (var r = 0; r < typedRows.length; r++) {
        var v = typedRows[r][c];
        if (typeof v === 'number' && isFinite(v)) {
          sum += v;
          numericCount++;
        }
      }
      if (numericCount > 0) {
        var rounded = Math.round(sum * 100) / 100;
        var colLbl = (isEn && col.labelEn) ? col.labelEn : (col.label || col.key);
        items.push({
          label: (isEn ? 'Total ' : 'إجمالي ') + colLbl,
          value: rounded.toLocaleString(isEn ? 'en-US' : 'en-US')
        });
      }
    }
    return items;
  }

  function encodeColLetters(colNum1Based) {
    var n = Number(colNum1Based);
    var out = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out || 'A';
  }

  function makeThinBorder(argb) {
    var side = { style: 'thin', color: { argb: argb || BRAND.borderLightArgb } };
    return { top: side, left: side, bottom: side, right: side };
  }

  function buildNormalizedSheetSpecs(sheetsConfig, options, coreHelper) {
    var opts = options || {};
    if (coreHelper && typeof coreHelper.buildCompressedExcelSheets === 'function' && opts.compressEnabled) {
      return coreHelper.buildCompressedExcelSheets(sheetsConfig, opts);
    }
    return (Array.isArray(sheetsConfig) ? sheetsConfig : []).map(function (cfg, idx) {
      return Object.assign({}, cfg || {}, {
        name: (cfg && cfg.name) || ('Sheet_' + (idx + 1)),
        headers: Array.isArray(cfg && cfg.headers) ? cfg.headers : [],
        rows: Array.isArray(cfg && cfg.rows) ? cfg.rows : [],
        preformattedAoa: Array.isArray(cfg && cfg.preformattedAoa) ? cfg.preformattedAoa : null
      });
    });
  }

  function toArgb(hex, fallback) {
    if (root.RGCrmStudioCore && typeof root.RGCrmStudioCore.hexToArgb === 'function') {
      return root.RGCrmStudioCore.hexToArgb(hex, fallback);
    }
    var raw = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9A-Fa-f]{6}$/.test(raw)) return 'FF' + raw.toUpperCase();
    if (/^[0-9A-Fa-f]{8}$/.test(raw)) return raw.toUpperCase();
    return fallback || BRAND.redArgb;
  }

  function applyDesignerColumns(headers, designerCols) {
    if (!Array.isArray(headers) || !headers.length || !Array.isArray(designerCols) || !designerCols.length) {
      return headers;
    }
    var byKey = {};
    headers.forEach(function (h) {
      if (h && h.key) byKey[h.key] = h;
    });
    // Verify at least one key overlaps (prevents breaking secondary sheets that use different schemas)
    var overlap = designerCols.some(function (dc) { return dc && dc.key && Boolean(byKey[dc.key]); });
    if (!overlap) return headers;

    var out = [];
    var seen = {};
    designerCols.forEach(function (dc) {
      if (!dc || !dc.key || !byKey[dc.key] || seen[dc.key]) return;
      seen[dc.key] = true;
      if (dc.visible === false) return;
      var cloned = Object.assign({}, byKey[dc.key]);
      if (dc.width !== undefined && dc.width !== null && Number(dc.width) > 0) {
        cloned._designerWidth = Math.max(8, Math.min(80, Number(dc.width)));
      }
      if (dc.align === 'left' || dc.align === 'center' || dc.align === 'right') {
        cloned._designerAlign = dc.align;
      }
      out.push(cloned);
    });
    // Include any new columns not listed in designerCols if visible fallback needed
    headers.forEach(function (h) {
      if (!h || !h.key || seen[h.key]) return;
      var match = designerCols.find(function (dc) { return dc && dc.key === h.key; });
      if (!match || match.visible !== false) out.push(h);
    });
    return out.length ? out : [headers[0]];
  }

  function buildWorkbook(ExcelJSLib, sheetsConfig, options, coreHelper) {
    if (!ExcelJSLib || typeof ExcelJSLib.Workbook !== 'function') {
      throw new Error('مكتبة ExcelJS غير محملة.');
    }

    var opts = options || {};
    var dCfg = (opts.designerConfig && typeof opts.designerConfig === 'object') ? opts.designerConfig : null;
    var bannerArgb = dCfg ? toArgb(dCfg.bannerColor, BRAND.redArgb) : BRAND.redArgb;
    var headerArgb = dCfg ? toArgb(dCfg.headerColor, BRAND.charcoalArgb) : BRAND.charcoalArgb;
    var accentArgb = dCfg ? toArgb(dCfg.accentColor, BRAND.redArgb) : BRAND.redArgb;
    var zebraArgb = dCfg ? toArgb(dCfg.zebraColor, BRAND.zebraArgb) : BRAND.zebraArgb;
    var summaryBgArgb = dCfg ? toArgb(dCfg.summaryBgColor, BRAND.redSoftArgb) : BRAND.redSoftArgb;
    var borderLightArgb = dCfg ? toArgb(dCfg.borderColor, BRAND.borderLightArgb) : BRAND.borderLightArgb;
    var headerTextArgb = dCfg ? toArgb(dCfg.headerTextColor, BRAND.whiteArgb) : BRAND.whiteArgb;
    var bodyTextArgb = dCfg ? toArgb(dCfg.bodyTextColor, BRAND.textDarkArgb) : BRAND.textDarkArgb;
    var headerFontSize = dCfg ? Math.max(9, Math.min(18, Number(dCfg.headerFontSize || 11))) : 11;
    var bodyFontSize = dCfg ? Math.max(8, Math.min(16, Number(dCfg.bodyFontSize || 10.5))) : 10.5;
    var densityMult = dCfg
      ? (dCfg.rowDensity === 'compact' ? 0.85 : (dCfg.rowDensity === 'comfortable' ? 1.25 : 1.0))
      : 1.0;

    var core = coreHelper || root.RGCrmCore || null;
    var lang = opts.lang === 'en' ? 'en' : 'ar';
    var isEn = lang === 'en';
    var isRtl = !isEn;
    var timeFormat = opts.timeFormat || ((root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h');
    var exportedAtText = opts.exportedAtText || formatExportTimestamp(opts.exportedAt, lang, timeFormat);

    var wb = new ExcelJSLib.Workbook();
    wb.creator = 'Rental Gate CRM';
    wb.lastModifiedBy = opts.exporterName || 'Rental Gate CRM';
    wb.created = new Date();
    wb.modified = new Date();

    var normalizedSheets = buildNormalizedSheetSpecs(sheetsConfig, opts, core);
    var usedSheetNames = [];

    normalizedSheets.forEach(function (cfg, sIdx) {
      var sheetTitle = sanitizeSheetTitle(cfg.name, sIdx, usedSheetNames);
      usedSheetNames.push(sheetTitle);
      var ws = wb.addWorksheet(sheetTitle, {
        views: [{ rightToLeft: isRtl }]
      });

      var headers = Array.isArray(cfg.headers) ? cfg.headers : [];
      var rawRows = Array.isArray(cfg.rows) ? cfg.rows : [];
      var preAoa = (Array.isArray(cfg.preformattedAoa) && cfg.preformattedAoa.length > 0) ? cfg.preformattedAoa : null;

      if (!preAoa && dCfg && Array.isArray(dCfg.columns) && dCfg.columns.length && headers.length) {
        headers = applyDesignerColumns(headers, dCfg.columns);
      }

      // Normalize headers & rows even if preformattedAoa was passed without explicit headers
      var headerLabels = [];
      var typedRows = [];
      var isPreAoa = false;

      if (preAoa) {
        isPreAoa = true;
        var hasSectionBanner = String((preAoa[0] && preAoa[0][0]) || '').indexOf('---') === 0;
        if (!hasSectionBanner && preAoa.length > 0) {
          headerLabels = preAoa[0].map(function (h) { return String(h === undefined || h === null ? '' : h); });
          typedRows = preAoa.slice(1);
          if (headers.length === 0) {
            headers = headerLabels.map(function (lbl, idx) {
              return { key: 'col_' + idx, label: lbl, labelEn: lbl };
            });
          }
        } else {
          var maxAoaCols = 1;
          for (var pIdx = 0; pIdx < preAoa.length; pIdx++) {
            if (Array.isArray(preAoa[pIdx]) && preAoa[pIdx].length > maxAoaCols) {
              maxAoaCols = preAoa[pIdx].length;
            }
          }
          for (var mc = 0; mc < maxAoaCols; mc++) {
            headerLabels.push(isEn ? ('Column ' + (mc + 1)) : ('عمود ' + (mc + 1)));
            headers.push({ key: 'col_' + mc, label: headerLabels[mc], labelEn: headerLabels[mc] });
          }
          typedRows = preAoa;
        }
      } else {
        if (headers.length === 0 && rawRows.length > 0 && typeof rawRows[0] === 'object') {
          headers = Object.keys(rawRows[0]).map(function (k) {
            return { key: k, label: k, labelEn: k };
          });
        }
        headerLabels = headers.map(function (h) {
          return (isEn && h.labelEn) ? h.labelEn : (h.label || h.key || '');
        });
        typedRows = rawRows.map(function (r) {
          return headers.map(function (h) {
            return resolveRawCellValue(h, r, lang, core, { timeFormat: timeFormat });
          });
        });
      }

      var colCount = Math.max(1, headers.length);
      var reportTitle = cfg.title || opts.title || cfg.name || (isEn ? 'CRM Report' : 'تقرير النظام');
      var periodText = cfg.periodText || opts.periodText || (isEn ? 'All Dates / Active Filter View' : 'كافة التواريخ / حسب الفلتر النشط');
      var filtersText = cfg.filtersText || opts.filtersText || '';
      var exporterName = cfg.exporterName || opts.exporterName || '';

      var allowSummaryRibbon = !dCfg || dCfg.showSummaryRibbon !== false;
      var summaryItems = allowSummaryRibbon
        ? (Array.isArray(cfg.summaryItems) && cfg.summaryItems.length
            ? cfg.summaryItems
            : (Array.isArray(opts.summaryItems) && opts.summaryItems.length && sIdx === 0
                ? opts.summaryItems
                : (!isPreAoa ? buildAutoSummaryItems(headers, typedRows, lang) : [])))
        : [];

      // Compute column widths first so dynamic row heights can wrap accurately
      var colWidths = [];
      for (var cIdx = 0; cIdx < colCount; cIdx++) {
        var customColW = headers[cIdx] && headers[cIdx]._designerWidth;
        var colWidth = customColW
          ? Math.max(8, Math.min(80, Number(customColW)))
          : computeColumnWidth(headers[cIdx], headerLabels[cIdx], typedRows, cIdx);
        colWidths.push(colWidth);
        ws.getColumn(cIdx + 1).width = colWidth;
      }
      var totalSheetChars = colWidths.reduce(function (acc, w) { return acc + w; }, 0);

      // =========================================================================
      // TOP BRAND HEADER BLOCK (Merged ONLY in Title/Metadata/Summary area!)
      // =========================================================================
      var curRowIdx = 1;

      // Row 1: Brand Title Banner (#D9232A Red default + #FFFFFF Bold Text)
      var brandTitleText = (isEn ? BRAND.nameEn : BRAND.nameAr) + '  —  ' + reportTitle;
      var titleRow = ws.getRow(curRowIdx);
      titleRow.getCell(1).value = brandTitleText;
      if (colCount > 1) {
        ws.mergeCells(curRowIdx, 1, curRowIdx, colCount);
      }
      for (var tc = 1; tc <= colCount; tc++) {
        var tCell = titleRow.getCell(tc);
        tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bannerArgb } };
        tCell.font = { name: BRAND.fontFamily, size: 15, bold: true, color: { argb: BRAND.whiteArgb } };
        tCell.alignment = {
          horizontal: isRtl ? 'right' : 'left',
          vertical: 'middle',
          wrapText: true,
          readingOrder: isRtl ? 'rtl' : 'ltr'
        };
        tCell.border = {
          top: { style: 'medium', color: { argb: accentArgb } },
          bottom: { style: 'thin', color: { argb: accentArgb } }
        };
      }
      var titleLines = estimateWrappedLineCount(brandTitleText, Math.max(40, totalSheetChars * 0.72));
      titleRow.height = Math.max(34, titleLines * 20 + 12);
      curRowIdx++;

      // Row 2: Metadata Bar (#303030 Dark Charcoal default + #FFFFFF Text)
      var metaParts = [
        (isEn ? 'Exported At: ' : 'تاريخ الاستخراج: ') + exportedAtText,
        (isEn ? 'Period: ' : 'الفترة المحددة: ') + periodText,
        (isEn ? 'Records: ' : 'عدد السجلات: ') + typedRows.length
      ];
      if (filtersText) {
        metaParts.push((isEn ? 'Filters: ' : 'الفلاتر: ') + filtersText);
      }
      if (exporterName) {
        metaParts.push((isEn ? 'By: ' : 'بواسطة: ') + exporterName);
      }
      var metaText = metaParts.join('   |   ');
      var metaRow = ws.getRow(curRowIdx);
      metaRow.getCell(1).value = metaText;
      if (colCount > 1) {
        ws.mergeCells(curRowIdx, 1, curRowIdx, colCount);
      }
      for (var mcIdx = 1; mcIdx <= colCount; mcIdx++) {
        var mCell = metaRow.getCell(mcIdx);
        mCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerArgb } };
        mCell.font = { name: BRAND.fontFamily, size: 10, bold: false, color: { argb: headerTextArgb } };
        mCell.alignment = {
          horizontal: isRtl ? 'right' : 'left',
          vertical: 'middle',
          wrapText: true,
          readingOrder: isRtl ? 'rtl' : 'ltr'
        };
        mCell.border = {
          bottom: { style: 'medium', color: { argb: accentArgb } }
        };
      }
      var metaLines = estimateWrappedLineCount(metaText, Math.max(48, totalSheetChars * 0.92));
      metaRow.height = Math.max(24, metaLines * 15 + 10);
      curRowIdx++;

      // Row 3 (Optional): Statistical Summary Ribbon (Above data table, isolated from sort/filter)
      if (summaryItems.length > 0) {
        var summaryText = (isEn ? 'Summary:  ' : 'الملخص الإحصائي:  ') +
          summaryItems.map(function (it) {
            return String(it.label || '') + ': ' + String(it.value !== undefined && it.value !== null ? it.value : '-');
          }).join('   |   ');
        var sumRow = ws.getRow(curRowIdx);
        sumRow.getCell(1).value = summaryText;
        if (colCount > 1) {
          ws.mergeCells(curRowIdx, 1, curRowIdx, colCount);
        }
        for (var sc = 1; sc <= colCount; sc++) {
          var sCell = sumRow.getCell(sc);
          sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: summaryBgArgb } };
          sCell.font = { name: BRAND.fontFamily, size: 10.5, bold: true, color: { argb: bodyTextArgb } };
          sCell.alignment = {
            horizontal: isRtl ? 'right' : 'left',
            vertical: 'middle',
            wrapText: true,
            readingOrder: isRtl ? 'rtl' : 'ltr'
          };
          sCell.border = {
            top: { style: 'thin', color: { argb: borderLightArgb } },
            bottom: { style: 'thin', color: { argb: accentArgb } },
            left: { style: 'thin', color: { argb: borderLightArgb } },
            right: { style: 'thin', color: { argb: borderLightArgb } }
          };
        }
        var sumLines = estimateWrappedLineCount(summaryText, Math.max(48, totalSheetChars * 0.9));
        sumRow.height = Math.max(24, sumLines * 16 + 8);
        curRowIdx++;
      }

      // Blank Spacer Row separating Header/Summary block from Sortable/Filterable Table
      var spacerRow = ws.getRow(curRowIdx);
      spacerRow.height = 8;
      curRowIdx++;

      // =========================================================================
      // DATA TABLE HEADER ROW (ZERO merged cells, AutoFilter + Freeze anchor)
      // =========================================================================
      var tableHeaderRowNum = curRowIdx;
      var headerRow = ws.getRow(tableHeaderRowNum);
      var maxHeaderLines = 1;
      for (var hc = 0; hc < colCount; hc++) {
        var hLbl = String(headerLabels[hc] || '');
        var hCell = headerRow.getCell(hc + 1);
        hCell.value = hLbl;
        hCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerArgb } };
        hCell.font = { name: BRAND.fontFamily, size: headerFontSize, bold: true, color: { argb: headerTextArgb } };
        hCell.alignment = {
          horizontal: 'center',
          vertical: 'middle',
          wrapText: true,
          readingOrder: isRtl ? 'rtl' : 'ltr'
        };
        hCell.border = {
          top: { style: 'thin', color: { argb: headerArgb } },
          bottom: { style: 'medium', color: { argb: accentArgb } },
          left: { style: 'thin', color: { argb: BRAND.borderHeaderDividerArgb } },
          right: { style: 'thin', color: { argb: BRAND.borderHeaderDividerArgb } }
        };
        var hLines = estimateWrappedLineCount(hLbl, colWidths[hc]);
        if (hLines > maxHeaderLines) maxHeaderLines = hLines;
      }
      headerRow.height = Math.max(28, Math.round((maxHeaderLines * 16 + 10) * densityMult));
      curRowIdx++;

      // =========================================================================
      // DATA ROWS (ZERO merged cells, alternating zebra, wrapText, auto heights)
      // =========================================================================
      var dataStartRowNum = curRowIdx;
      var dataEndRowNum = dataStartRowNum - 1;

      if (typedRows.length === 0) {
        var emptyRow = ws.getRow(curRowIdx);
        emptyRow.getCell(1).value = isEn ? 'No records match the current filters.' : 'لا توجد سجلات مطابقة للفلاتر الحالية.';
        for (var ec = 1; ec <= colCount; ec++) {
          var eCell = emptyRow.getCell(ec);
          eCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.whiteArgb } };
          eCell.font = { name: BRAND.fontFamily, size: bodyFontSize, italic: true, color: { argb: BRAND.textMutedArgb } };
          eCell.alignment = { horizontal: isRtl ? 'right' : 'left', vertical: 'middle', wrapText: true };
          eCell.border = makeThinBorder(borderLightArgb);
        }
        emptyRow.height = 28;
        curRowIdx++;
      } else {
        for (var rIdx = 0; rIdx < typedRows.length; rIdx++) {
          var rowVals = typedRows[rIdx];
          var xlRow = ws.getRow(curRowIdx);
          var isOddRow = (rIdx % 2) === 1;
          var rowBgArgb = isOddRow ? zebraArgb : BRAND.whiteArgb;
          var maxRowLines = 1;
          var isBannerRow = isPreAoa && Array.isArray(rowVals) && rowVals.length === 1 && String(rowVals[0] || '').indexOf('---') === 0;

          for (var c = 0; c < colCount; c++) {
            var colDef = headers[c] || {};
            var cellVal = Array.isArray(rowVals) ? rowVals[c] : undefined;
            if (cellVal === undefined || cellVal === null) cellVal = '';

            var cell = xlRow.getCell(c + 1);
            cell.value = cellVal;

            if (isBannerRow) {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: summaryBgArgb } };
              cell.font = { name: BRAND.fontFamily, size: bodyFontSize, bold: true, color: { argb: accentArgb } };
            } else {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBgArgb } };
              cell.font = { name: BRAND.fontFamily, size: bodyFontSize, bold: false, color: { argb: bodyTextArgb } };
            }

            var isNum = typeof cellVal === 'number' && isFinite(cellVal);
            var isLtr = isLtrColumn(colDef);
            var isNotes = isNotesOrLongColumn(colDef);
            var horizAlign = colDef._designerAlign
              ? colDef._designerAlign
              : (isNotes
                  ? (isRtl ? 'right' : 'left')
                  : (isNum || isLtr ? 'center' : (isRtl ? 'right' : 'left')));

            cell.alignment = {
              horizontal: horizAlign,
              vertical: 'middle',
              wrapText: true,
              readingOrder: isLtr ? 'ltr' : (isRtl ? 'rtl' : 'ltr')
            };

            if (isNum) {
              cell.numFmt = Number.isInteger(cellVal) ? '#,##0' : '#,##0.00';
            }

            cell.border = makeThinBorder(borderLightArgb);

            var linesNeeded = estimateWrappedLineCount(cellVal, colWidths[c]);
            if (linesNeeded > maxRowLines) maxRowLines = linesNeeded;
          }

          xlRow.height = Math.max(19, Math.min(280, Math.round((maxRowLines * 15.5 + 8) * densityMult)));
          dataEndRowNum = curRowIdx;
          curRowIdx++;
        }

        // =======================================================================
        // FOOTER TOTALS ROW (Separated by blank row, OUTSIDE AutoFilter range!)
        // =======================================================================
        var allowTotals = !dCfg || dCfg.showTotalsRow !== false;
        if (!isPreAoa && typedRows.length > 0 && allowTotals) {
          var hasAnySummable = headers.some(isSummableNumericColumn);
          if (hasAnySummable) {
            var footerSpacer = ws.getRow(curRowIdx);
            footerSpacer.height = 8;
            curRowIdx++;

            var totalRow = ws.getRow(curRowIdx);
            for (var fc = 0; fc < colCount; fc++) {
              var fCol = headers[fc];
              var fCell = totalRow.getCell(fc + 1);
              var colLet = encodeColLetters(fc + 1);
              var rangeRef = colLet + dataStartRowNum + ':' + colLet + dataEndRowNum;

              if (fc === 0) {
                fCell.value = isEn ? ('Filtered Count / Totals') : ('إجمالي / عدد النتائج المصفاة');
              } else if (isSummableNumericColumn(fCol)) {
                var cachedSum = 0;
                for (var sr = 0; sr < typedRows.length; sr++) {
                  var sv = typedRows[sr][fc];
                  if (typeof sv === 'number' && isFinite(sv)) cachedSum += sv;
                }
                var roundedSum = Math.round(cachedSum * 100) / 100;
                fCell.value = {
                  formula: 'SUBTOTAL(109,' + rangeRef + ')',
                  result: roundedSum
                };
                fCell.numFmt = Number.isInteger(roundedSum) ? '#,##0' : '#,##0.00';
              } else if (fc === 1 && colCount >= 2) {
                fCell.value = {
                  formula: 'SUBTOTAL(103,A' + dataStartRowNum + ':A' + dataEndRowNum + ')',
                  result: typedRows.length
                };
                fCell.numFmt = '#,##0';
              } else {
                fCell.value = '';
              }

              fCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: summaryBgArgb } };
              fCell.font = { name: BRAND.fontFamily, size: bodyFontSize, bold: true, color: { argb: bodyTextArgb } };
              fCell.alignment = {
                horizontal: (fc === 0 && isRtl) ? 'right' : (fc === 0 ? 'left' : 'center'),
                vertical: 'middle',
                wrapText: true,
                readingOrder: isRtl ? 'rtl' : 'ltr'
              };
              fCell.border = {
                top: { style: 'medium', color: { argb: accentArgb } },
                bottom: { style: 'thin', color: { argb: borderLightArgb } },
                left: { style: 'thin', color: { argb: borderLightArgb } },
                right: { style: 'thin', color: { argb: borderLightArgb } }
              };
            }
            totalRow.height = 25;
            curRowIdx++;
          }
        }
      }

      // =========================================================================
      // FREEZE HEADERS, AUTOFILTER, RTL VIEW & PRINT SETUP
      // =========================================================================
      if (!dCfg || dCfg.freezeHeader !== false) {
        ws.views = [{
          state: 'frozen',
          ySplit: tableHeaderRowNum,
          xSplit: 0,
          rightToLeft: isRtl,
          activeCell: 'A' + (tableHeaderRowNum + 1)
        }];
      } else {
        ws.views = [{ rightToLeft: isRtl }];
      }

      if (typedRows.length > 0 && colCount > 0 && !isPreAoa && (!dCfg || dCfg.autoFilter !== false)) {
        ws.autoFilter = {
          from: { row: tableHeaderRowNum, column: 1 },
          to: { row: dataEndRowNum, column: colCount }
        };
      }

      var cfgOrient = dCfg && dCfg.orientation && dCfg.orientation !== 'auto'
        ? dCfg.orientation
        : (colCount >= 6 ? 'landscape' : 'portrait');
      var cfgPaperSize = dCfg && dCfg.paperSize ? Number(dCfg.paperSize) : 9;
      var marginPreset = (dCfg && dCfg.marginPreset) || 'normal';
      var sideMargin = marginPreset === 'narrow' ? 0.25 : (marginPreset === 'wide' ? 0.72 : 0.35);
      var tbMargin = marginPreset === 'narrow' ? 0.35 : (marginPreset === 'wide' ? 0.85 : 0.5);

      ws.pageSetup = {
        orientation: cfgOrient,
        paperSize: cfgPaperSize,
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        showGridLines: !dCfg || dCfg.showGridLines !== false,
        printTitlesRow: tableHeaderRowNum + ':' + tableHeaderRowNum,
        margins: {
          left: sideMargin,
          right: sideMargin,
          top: tbMargin,
          bottom: tbMargin,
          header: 0.25,
          footer: 0.25
        }
      };

      ws.headerFooter = {
        oddFooter: isRtl
          ? '&Rبوابة التأجير — Rental Gate CRM&Lصفحة &P من &N'
          : '&LRental Gate CRM&RPage &P of &N'
      };
    });

    return wb;
  }

  async function ensureExcelJsLoaded() {
    if (root.ExcelJS && typeof root.ExcelJS.Workbook === 'function') return root.ExcelJS;
    if (typeof root.RGLoadVendorScript === 'function') {
      await root.RGLoadVendorScript('assets/vendor/exceljs.min.js');
    }
    if (!root.ExcelJS || typeof root.ExcelJS.Workbook !== 'function') {
      throw new Error('مكتبة ExcelJS غير محملة.');
    }
    return root.ExcelJS;
  }

  function triggerBlobDownload(buffer, filename) {
    var blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename || 'rental-gate-report.xlsx';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(function () {
      try { if (link.parentNode) link.parentNode.removeChild(link); } catch (_e1) {}
      try { URL.revokeObjectURL(url); } catch (_e2) {}
    }, 1500);
  }

  async function exportWorkbook(sheetsConfig, filename, options) {
    var ExcelJSLib = await ensureExcelJsLoaded();
    var opts = Object.assign({}, options || {});
    if (!opts.lang && typeof document !== 'undefined') {
      opts.lang = document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar';
    }
    if (!opts.exporterName && root.RGAuth && typeof root.RGAuth.getUser === 'function') {
      var u = root.RGAuth.getUser();
      if (u && u.name) opts.exporterName = u.name;
    }
    var wb = buildWorkbook(ExcelJSLib, sheetsConfig, opts, root.RGCrmCore || null);
    var buf = await wb.xlsx.writeBuffer();
    triggerBlobDownload(buf, filename || 'rental-gate-report.xlsx');
    return {
      sheetCount: wb.worksheets.length,
      sheetNames: wb.worksheets.map(function (ws) { return ws.name; }),
      compressed: Boolean(opts.compressEnabled),
      styled: true
    };
  }

  /* ============================================================================
     INTERACTIVE APPLE LIQUID GLASS EXCEL DESIGNER STUDIO MODAL
     ============================================================================ */
  var STUDIO_ROOT_ID = 'rg-xl-studio-root';
  var STUDIO_PREFS_KEY = 'rg_crm_excel_studio_prefs_v1';
  var STUDIO_TEMPLATES_KEY = 'rg_crm_excel_studio_templates_v1';
  var activeStudio = null;

  function escHtml(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readJsonStorage(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {}
  }

  function closeStudio() {
    if (!activeStudio) return false;
    var s = activeStudio;
    activeStudio = null;
    if (s.keyHandler && typeof document !== 'undefined') {
      document.removeEventListener('keydown', s.keyHandler);
    }
    var rootEl = document.getElementById(STUDIO_ROOT_ID);
    if (rootEl) rootEl.innerHTML = '';
    if (s.restoreFocusEl && s.restoreFocusEl.isConnected) {
      try { s.restoreFocusEl.focus({ preventScroll: true }); } catch (_e) {}
    }
    return true;
  }

  function isStudioOpen() {
    return Boolean(activeStudio);
  }

  function openStudio(sheetsConfig, filename, options) {
    if (typeof document === 'undefined') return Promise.resolve({ studioOpened: false });
    if (activeStudio) closeStudio();

    var studioCore = root.RGCrmStudioCore;
    var core = root.RGCrmCore || null;
    var opts = Object.assign({}, options || {});
    var lang = opts.lang === 'en' ? 'en' : (document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar');
    var isEn = lang === 'en';
    var isRtl = !isEn;
    var timeFormat = opts.timeFormat || ((root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h');
    var normalizedSheets = buildNormalizedSheetSpecs(sheetsConfig, opts, core);
    var primarySheet = normalizedSheets[0] || { name: 'Report', headers: [], rows: [] };
    var baseColumns = (Array.isArray(primarySheet.headers) ? primarySheet.headers : []).slice();
    if (baseColumns.length === 0 && Array.isArray(primarySheet.rows) && primarySheet.rows.length > 0 && typeof primarySheet.rows[0] === 'object') {
      baseColumns = Object.keys(primarySheet.rows[0]).map(function (k) { return { key: k, label: k, labelEn: k }; });
    }

    var savedGlobalPrefs = readJsonStorage(STUDIO_PREFS_KEY, null);
    var savedTemplates = studioCore ? studioCore.normalizeSavedTemplates(readJsonStorage(STUDIO_TEMPLATES_KEY, [])) : [];

    var initialOverrides = Object.assign({}, savedGlobalPrefs || {});
    delete initialOverrides.columns; // Always initialize columns from current report schema
    var initialCfg = studioCore
      ? studioCore.createDefaultExcelDesignerConfig(baseColumns, initialOverrides)
      : { presetId: 'executive_report', bannerColor: '#D9232A', headerColor: '#303030', accentColor: '#D9232A', zebraColor: '#F8F9FA', summaryBgColor: '#FDF2F2', borderColor: '#DADDE2', headerTextColor: '#FFFFFF', bodyTextColor: '#1F2937', headerFontSize: 11, bodyFontSize: 10.5, rowDensity: 'normal', orientation: 'landscape', paperSize: 9, marginPreset: 'normal', showSummaryRibbon: true, showTotalsRow: true, freezeHeader: true, autoFilter: true, showGridLines: true, columns: baseColumns.map(function (c) { return { key: c.key, label: c.label || c.key, labelEn: c.labelEn || c.label || c.key, visible: true, width: null, align: 'auto' }; }) };

    var history = studioCore ? studioCore.createUndoHistory(initialCfg, 35) : {
      _s: initialCfg,
      current: function () { return JSON.parse(JSON.stringify(this._s)); },
      push: function (n) { this._s = JSON.parse(JSON.stringify(n)); return this.current(); },
      undo: function () { return this.current(); },
      redo: function () { return this.current(); },
      canUndo: function () { return false; },
      canRedo: function () { return false; },
      reset: function (n) { this._s = JSON.parse(JSON.stringify(n)); return this.current(); }
    };

    var rootEl = document.getElementById(STUDIO_ROOT_ID);
    if (!rootEl) {
      rootEl = document.createElement('div');
      rootEl.id = STUDIO_ROOT_ID;
      document.body.appendChild(rootEl);
    }

    var activeTab = 'presets';
    var session = {
      restoreFocusEl: document.activeElement,
      keyHandler: null
    };
    activeStudio = session;

    function persistPrefs(cfg) {
      var copy = Object.assign({}, cfg);
      delete copy.columns;
      writeJsonStorage(STUDIO_PREFS_KEY, copy);
    }

    function commitConfig(nextCfg) {
      var updated = history.push(nextCfg);
      persistPrefs(updated);
      renderStudio();
    }

    function renderPreviewHtml(cfg) {
      var reportTitle = primarySheet.title || opts.title || primarySheet.name || (isEn ? 'CRM Report' : 'تقرير النظام');
      var exportedAtText = formatExportTimestamp(opts.exportedAt, lang, timeFormat);
      var periodText = primarySheet.periodText || opts.periodText || (isEn ? 'All Dates / Active Filter View' : 'كافة التواريخ / حسب الفلتر النشط');
      var filtersText = primarySheet.filtersText || opts.filtersText || '';
      var activeHeaders = applyDesignerColumns(baseColumns, cfg.columns);
      var sampleRows = Array.isArray(primarySheet.rows) ? primarySheet.rows.slice(0, 22) : [];
      var typedSample = sampleRows.map(function (r) {
        return activeHeaders.map(function (h) {
          return resolveRawCellValue(h, r, lang, core, { timeFormat: timeFormat });
        });
      });

      var summaryItems = (cfg.showSummaryRibbon !== false)
        ? (Array.isArray(primarySheet.summaryItems) && primarySheet.summaryItems.length
            ? primarySheet.summaryItems
            : buildAutoSummaryItems(activeHeaders, typedSample, lang))
        : [];

      var padPx = cfg.rowDensity === 'compact' ? '4px 8px' : (cfg.rowDensity === 'comfortable' ? '10px 12px' : '7px 10px');
      var borderStyle = cfg.showGridLines !== false ? ('1px solid ' + escHtml(cfg.borderColor)) : '1px solid transparent';

      var metaParts = [
        (isEn ? 'Exported: ' : 'الاستخراج: ') + exportedAtText,
        (isEn ? 'Period: ' : 'الفترة: ') + periodText,
        (isEn ? 'Total Rows: ' : 'إجمالي السجلات: ') + (Array.isArray(primarySheet.rows) ? primarySheet.rows.length : 0)
      ];
      if (filtersText) metaParts.push((isEn ? 'Filters: ' : 'الفلاتر: ') + filtersText);

      return '<div class="rg-xl-sheet-paper" dir="' + (isRtl ? 'rtl' : 'ltr') + '">' +
        '<div class="rg-xl-sheet-banner" style="background:' + escHtml(cfg.bannerColor) + ';">' +
          escHtml((isEn ? BRAND.nameEn : BRAND.nameAr) + '  —  ' + reportTitle) +
        '</div>' +
        '<div class="rg-xl-sheet-meta" style="background:' + escHtml(cfg.headerColor) + ';color:' + escHtml(cfg.headerTextColor) + ';border-bottom-color:' + escHtml(cfg.accentColor) + ';">' +
          escHtml(metaParts.join('   |   ')) +
        '</div>' +
        (summaryItems.length
          ? '<div class="rg-xl-sheet-summary" style="background:' + escHtml(cfg.summaryBgColor) + ';color:' + escHtml(cfg.bodyTextColor) + ';border-bottom:2px solid ' + escHtml(cfg.accentColor) + ';">' +
              escHtml((isEn ? 'Summary: ' : 'الملخص: ') + summaryItems.map(function (it) { return String(it.label || '') + ': ' + String(it.value != null ? it.value : '-'); }).join('  |  ')) +
            '</div>'
          : '') +
        '<div style="height:8px;background:#ffffff;"></div>' +
        '<table class="rg-xl-preview-table">' +
          '<thead><tr>' +
            activeHeaders.map(function (h) {
              var lbl = (isEn && h.labelEn) ? h.labelEn : (h.label || h.key || '');
              return '<th style="background:' + escHtml(cfg.headerColor) + ';color:' + escHtml(cfg.headerTextColor) + ';font-size:' + escHtml(cfg.headerFontSize) + 'pt;padding:' + padPx + ';border:' + borderStyle + ';border-bottom:2px solid ' + escHtml(cfg.accentColor) + ';">' + escHtml(lbl) + '</th>';
            }).join('') +
          '</tr></thead>' +
          '<tbody>' +
            (typedSample.length === 0
              ? '<tr><td colspan="' + Math.max(1, activeHeaders.length) + '" style="padding:18px;text-align:center;color:#6b7280;">' + escHtml(isEn ? 'No data rows to preview.' : 'لا توجد صفوف بيانات للمعاينة.') + '</td></tr>'
              : typedSample.map(function (rVals, rIdx) {
                  var rowBg = (rIdx % 2 === 1) ? cfg.zebraColor : '#FFFFFF';
                  return '<tr style="background:' + escHtml(rowBg) + ';color:' + escHtml(cfg.bodyTextColor) + ';">' +
                    activeHeaders.map(function (h, cIdx) {
                      var v = rVals[cIdx];
                      var alignCss = h._designerAlign
                        ? h._designerAlign
                        : ((typeof v === 'number' || isLtrColumn(h)) ? 'center' : (isRtl ? 'right' : 'left'));
                      var dirAttr = isLtrColumn(h) ? 'ltr' : (isRtl ? 'rtl' : 'ltr');
                      return '<td dir="' + dirAttr + '" style="text-align:' + alignCss + ';font-size:' + escHtml(cfg.bodyFontSize) + 'pt;padding:' + padPx + ';border:' + borderStyle + ';">' + escHtml(v === undefined || v === null ? '' : v) + '</td>';
                    }).join('') +
                  '</tr>';
                }).join('')) +
          '</tbody>' +
        '</table>' +
      '</div>';
    }

    function renderInspectorPane(cfg) {
      var presets = (studioCore && studioCore.EXCEL_PRESETS) || [];
      if (activeTab === 'presets') {
        return '<div class="rg-pdf-field-group">' +
          '<span class="rg-pdf-mini-label">' + (isEn ? 'Built-in Brand Presets (6)' : 'القوالب الاحترافية الجاهزة (6)') + '</span>' +
          '<div class="rg-xl-presets-grid">' +
            presets.map(function (p) {
              var active = cfg.presetId === p.id;
              return '<button type="button" class="rg-xl-preset-card' + (active ? ' is-active' : '') + '" data-xl-preset="' + escHtml(p.id) + '">' +
                '<div class="rg-xl-preset-swatches">' +
                  '<span class="rg-xl-preset-dot" style="background:' + escHtml(p.bannerColor) + ';"></span>' +
                  '<span class="rg-xl-preset-dot" style="background:' + escHtml(p.headerColor) + ';"></span>' +
                  '<span class="rg-xl-preset-dot" style="background:' + escHtml(p.zebraColor) + ';"></span>' +
                '</div>' +
                '<strong style="font-size:12px;color:var(--text-primary);">' + escHtml(isEn ? p.nameEn : p.nameAr) + '</strong>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="rg-pdf-field-group" style="margin-top:8px;">' +
          '<span class="rg-pdf-mini-label">' + (isEn ? 'Saved Custom Templates' : 'قوالبي المحفوظة') + '</span>' +
          '<div style="display:flex;gap:6px;">' +
            '<input type="text" class="input" id="rg-xl-tpl-name" placeholder="' + (isEn ? 'Template name...' : 'اسم القالب المخصص...') + '" style="flex:1;min-width:0;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="rg-xl-save-tpl-btn">' + (isEn ? 'Save' : 'حفظ') + '</button>' +
          '</div>' +
          (savedTemplates.length === 0
            ? '<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">' + (isEn ? 'No saved Excel templates yet.' : 'لا توجد قوالب محفوظة بعد.') + '</div>'
            : '<div class="rg-xl-col-list" style="margin-top:8px;">' + savedTemplates.map(function (tpl) {
                return '<div class="rg-xl-col-row">' +
                  '<button type="button" class="btn-link-inline" data-xl-apply-tpl="' + escHtml(tpl.id) + '" style="font-weight:700;font-size:12px;text-align:start;flex:1;">' + escHtml(tpl.name) + '</button>' +
                  '<button type="button" class="btn btn-sm btn-danger" data-xl-del-tpl="' + escHtml(tpl.id) + '" aria-label="' + (isEn ? 'Delete template' : 'حذف القالب') + '">×</button>' +
                '</div>';
              }).join('') + '</div>') +
        '</div>';
      }

      if (activeTab === 'columns') {
        var cols = Array.isArray(cfg.columns) ? cfg.columns : [];
        return '<div class="rg-pdf-field-group">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '<span class="rg-pdf-mini-label">' + (isEn ? 'Drag or click arrows to reorder' : 'اسحب أو استخدم الأسهم لترتيب الأعمدة') + '</span>' +
            '<button type="button" class="btn-link-inline" id="rg-xl-cols-show-all">' + (isEn ? 'Show All' : 'إظهار الكل') + '</button>' +
          '</div>' +
          '<div class="rg-xl-col-list" id="rg-xl-cols-list">' +
            cols.map(function (c, idx) {
              var lbl = isEn ? (c.labelEn || c.label || c.key) : (c.label || c.key);
              return '<div class="rg-xl-col-row" draggable="true" data-xl-col-key="' + escHtml(c.key) + '">' +
                '<label style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;cursor:pointer;">' +
                  '<input type="checkbox" class="rg-xl-col-chk" data-xl-col-vis="' + escHtml(c.key) + '"' + (c.visible !== false ? ' checked' : '') + '>' +
                  '<span style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escHtml(lbl) + '</span>' +
                '</label>' +
                '<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">' +
                  '<select class="select" data-xl-col-align="' + escHtml(c.key) + '" style="width:66px;min-height:26px;padding:2px 4px;font-size:11px;" aria-label="' + escHtml(lbl + ' align') + '">' +
                    '<option value="auto"' + (c.align === 'auto' ? ' selected' : '') + '>' + (isEn ? 'Auto' : 'تلقائي') + '</option>' +
                    '<option value="right"' + (c.align === 'right' ? ' selected' : '') + '>' + (isEn ? 'Right' : 'يمين') + '</option>' +
                    '<option value="center"' + (c.align === 'center' ? ' selected' : '') + '>' + (isEn ? 'Center' : 'وسط') + '</option>' +
                    '<option value="left"' + (c.align === 'left' ? ' selected' : '') + '>' + (isEn ? 'Left' : 'يسار') + '</option>' +
                  '</select>' +
                  '<input type="number" class="input mono tabular-nums" data-xl-col-width="' + escHtml(c.key) + '" min="8" max="80" placeholder="Auto" value="' + escHtml(c.width || '') + '" style="width:52px;min-height:26px;padding:2px 4px;font-size:11px;" aria-label="' + escHtml(lbl + ' width') + '">' +
                  '<button type="button" class="rg-pdf-col-move" data-xl-col-move="up" data-xl-col-key="' + escHtml(c.key) + '"' + (idx === 0 ? ' disabled' : '') + ' aria-label="Move up">▲</button>' +
                  '<button type="button" class="rg-pdf-col-move" data-xl-col-move="down" data-xl-col-key="' + escHtml(c.key) + '"' + (idx === cols.length - 1 ? ' disabled' : '') + ' aria-label="Move down">▼</button>' +
                '</div>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>';
      }

      if (activeTab === 'styling') {
        return '<div class="rg-pdf-two-col">' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Banner Color' : 'لون الترويسة') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="bannerColor" value="' + escHtml(cfg.bannerColor) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Table Header' : 'رأس الجدول') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="headerColor" value="' + escHtml(cfg.headerColor) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Accent Border' : 'لون التمييز') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="accentColor" value="' + escHtml(cfg.accentColor) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Zebra Row' : 'تظليل الصفوف') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="zebraColor" value="' + escHtml(cfg.zebraColor) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Summary Bg' : 'خلفية الملخص') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="summaryBgColor" value="' + escHtml(cfg.summaryBgColor) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Grid Border' : 'لون الحدود') + '</label><input type="color" class="rg-pdf-color-picker" data-xl-color="borderColor" value="' + escHtml(cfg.borderColor) + '"></div>' +
        '</div>' +
        '<div class="rg-pdf-two-col">' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Header Font (pt)' : 'حجم خط الرأس') + '</label><input type="number" class="input mono tabular-nums" data-xl-num="headerFontSize" min="9" max="18" step="0.5" value="' + escHtml(cfg.headerFontSize) + '"></div>' +
          '<div class="rg-pdf-field-group"><label class="rg-pdf-mini-label">' + (isEn ? 'Body Font (pt)' : 'حجم خط البيانات') + '</label><input type="number" class="input mono tabular-nums" data-xl-num="bodyFontSize" min="8" max="16" step="0.5" value="' + escHtml(cfg.bodyFontSize) + '"></div>' +
        '</div>' +
        '<div class="rg-pdf-field-group">' +
          '<span class="rg-pdf-mini-label">' + (isEn ? 'Row Density' : 'كثافة وارتفاع الصفوف') + '</span>' +
          '<div class="rg-pdf-seg-group">' +
            '<button type="button" class="rg-pdf-seg-btn' + (cfg.rowDensity === 'compact' ? ' is-active' : '') + '" data-xl-density="compact">' + (isEn ? 'Compact' : 'مضغوط') + '</button>' +
            '<button type="button" class="rg-pdf-seg-btn' + (cfg.rowDensity === 'normal' ? ' is-active' : '') + '" data-xl-density="normal">' + (isEn ? 'Normal' : 'قياسي') + '</button>' +
            '<button type="button" class="rg-pdf-seg-btn' + (cfg.rowDensity === 'comfortable' ? ' is-active' : '') + '" data-xl-density="comfortable">' + (isEn ? 'Comfortable' : 'مريح') + '</button>' +
          '</div>' +
        '</div>';
      }

      // activeTab === 'page'
      return '<div class="rg-pdf-field-group">' +
        '<label class="rg-pdf-mini-label">' + (isEn ? 'Page Orientation' : 'اتجاه الصفحة والطباعة') + '</label>' +
        '<select class="select" data-xl-select="orientation">' +
          '<option value="auto"' + (cfg.orientation === 'auto' ? ' selected' : '') + '>' + (isEn ? 'Auto by Column Count' : 'تلقائي حسب الأعمدة') + '</option>' +
          '<option value="landscape"' + (cfg.orientation === 'landscape' ? ' selected' : '') + '>' + (isEn ? 'Landscape' : 'أفقي (Landscape)') + '</option>' +
          '<option value="portrait"' + (cfg.orientation === 'portrait' ? ' selected' : '') + '>' + (isEn ? 'Portrait' : 'عمودي (Portrait)') + '</option>' +
        '</select>' +
      '</div>' +
      '<div class="rg-pdf-two-col">' +
        '<div class="rg-pdf-field-group">' +
          '<label class="rg-pdf-mini-label">' + (isEn ? 'Paper Size' : 'مقاس الورق') + '</label>' +
          '<select class="select" data-xl-select="paperSize">' +
            '<option value="9"' + (Number(cfg.paperSize) === 9 ? ' selected' : '') + '>A4</option>' +
            '<option value="1"' + (Number(cfg.paperSize) === 1 ? ' selected' : '') + '>Letter</option>' +
            '<option value="5"' + (Number(cfg.paperSize) === 5 ? ' selected' : '') + '>Legal</option>' +
          '</select>' +
        '</div>' +
        '<div class="rg-pdf-field-group">' +
          '<label class="rg-pdf-mini-label">' + (isEn ? 'Margins' : 'الهوامش') + '</label>' +
          '<select class="select" data-xl-select="marginPreset">' +
            '<option value="normal"' + (cfg.marginPreset === 'normal' ? ' selected' : '') + '>' + (isEn ? 'Normal' : 'عادية') + '</option>' +
            '<option value="narrow"' + (cfg.marginPreset === 'narrow' ? ' selected' : '') + '>' + (isEn ? 'Narrow' : 'ضيقة') + '</option>' +
            '<option value="wide"' + (cfg.marginPreset === 'wide' ? ' selected' : '') + '>' + (isEn ? 'Wide' : 'واسعة') + '</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="rg-pdf-toggles-stack">' +
        '<label class="rg-pdf-mini-switch"><input type="checkbox" data-xl-bool="showSummaryRibbon"' + (cfg.showSummaryRibbon !== false ? ' checked' : '') + '><span class="rg-pdf-mini-switch-box"></span><span>' + (isEn ? 'Summary Ribbon' : 'شريط الملخص الإحصائي') + '</span></label>' +
        '<label class="rg-pdf-mini-switch"><input type="checkbox" data-xl-bool="showTotalsRow"' + (cfg.showTotalsRow !== false ? ' checked' : '') + '><span class="rg-pdf-mini-switch-box"></span><span>' + (isEn ? 'Formula Totals Footer' : 'صف الإجماليات والمعادلات') + '</span></label>' +
        '<label class="rg-pdf-mini-switch"><input type="checkbox" data-xl-bool="freezeHeader"' + (cfg.freezeHeader !== false ? ' checked' : '') + '><span class="rg-pdf-mini-switch-box"></span><span>' + (isEn ? 'Freeze Header Row' : 'تجميد صف العناوين') + '</span></label>' +
        '<label class="rg-pdf-mini-switch"><input type="checkbox" data-xl-bool="autoFilter"' + (cfg.autoFilter !== false ? ' checked' : '') + '><span class="rg-pdf-mini-switch-box"></span><span>' + (isEn ? 'Excel AutoFilter' : 'تفعيل الفرز التلقائي (AutoFilter)') + '</span></label>' +
        '<label class="rg-pdf-mini-switch"><input type="checkbox" data-xl-bool="showGridLines"' + (cfg.showGridLines !== false ? ' checked' : '') + '><span class="rg-pdf-mini-switch-box"></span><span>' + (isEn ? 'Show Worksheet Gridlines' : 'إظهار خطوط الشبكة') + '</span></label>' +
      '</div>';
    }

    function renderStudio() {
      if (activeStudio !== session) return;
      var cfg = history.current();
      var titleLabel = primarySheet.title || opts.title || primarySheet.name || (isEn ? 'Excel Workbook Studio' : 'مصمم ملفات Excel');

      rootEl.innerHTML =
        '<div class="rg-xl-backdrop" id="rg-xl-backdrop" role="dialog" aria-modal="true" aria-labelledby="rg-xl-title">' +
          '<div class="rg-xl-modal">' +
            '<div class="rg-xl-toolbar">' +
              '<div style="display:flex;align-items:center;gap:10px;">' +
                '<span class="rg-export-item-badge is-studio" aria-hidden="true">XLSX</span>' +
                '<div>' +
                  '<h3 style="margin:0;font-size:15px;font-weight:700;color:var(--text-primary);" id="rg-xl-title">' + escHtml(isEn ? 'Excel Designer Studio' : 'استوديو تصميم وتخصيص Excel') + '</h3>' +
                  '<div style="font-size:11.5px;color:var(--text-muted);">' + escHtml(titleLabel) + ' · <span class="tabular-nums">' + (Array.isArray(primarySheet.rows) ? primarySheet.rows.length : 0) + ' ' + (isEn ? 'rows' : 'سجل') + '</span></div>' +
                '</div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                '<button type="button" class="btn btn-sm" id="rg-xl-undo-btn"' + (history.canUndo() ? '' : ' disabled') + ' title="Ctrl+Z">' + (isEn ? 'Undo' : 'تراجع') + '</button>' +
                '<button type="button" class="btn btn-sm" id="rg-xl-redo-btn"' + (history.canRedo() ? '' : ' disabled') + ' title="Ctrl+Y">' + (isEn ? 'Redo' : 'إعادة') + '</button>' +
                '<button type="button" class="btn btn-sm" id="rg-xl-reset-btn">' + (isEn ? 'Reset' : 'افتراضي') + '</button>' +
                '<button type="button" class="btn btn-sm btn-primary" id="rg-xl-export-btn">' + (isEn ? 'Export .xlsx' : 'تصدير .xlsx الآن') + '</button>' +
                '<button type="button" class="btn btn-sm" id="rg-xl-close-btn">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="rg-xl-body">' +
              '<div class="rg-xl-preview-stage" id="rg-xl-preview-stage">' +
                renderPreviewHtml(cfg) +
              '</div>' +
              '<aside class="rg-xl-inspector" aria-label="' + escHtml(isEn ? 'Excel Design Inspector' : 'لوحة تخصيص Excel') + '">' +
                '<div class="rg-xl-inspector-tabs" role="tablist">' +
                  '<button type="button" class="rg-xl-tab-btn' + (activeTab === 'presets' ? ' is-active' : '') + '" data-xl-tab="presets">' + (isEn ? 'Presets' : 'القوالب') + '</button>' +
                  '<button type="button" class="rg-xl-tab-btn' + (activeTab === 'columns' ? ' is-active' : '') + '" data-xl-tab="columns">' + (isEn ? 'Columns' : 'الأعمدة') + '</button>' +
                  '<button type="button" class="rg-xl-tab-btn' + (activeTab === 'styling' ? ' is-active' : '') + '" data-xl-tab="styling">' + (isEn ? 'Styling' : 'الألوان') + '</button>' +
                  '<button type="button" class="rg-xl-tab-btn' + (activeTab === 'page' ? ' is-active' : '') + '" data-xl-tab="page">' + (isEn ? 'Page' : 'الصفحة') + '</button>' +
                '</div>' +
                '<div class="rg-xl-inspector-scroll" id="rg-xl-inspector-scroll">' +
                  renderInspectorPane(cfg) +
                '</div>' +
              '</aside>' +
            '</div>' +
          '</div>' +
        '</div>';

      var backdrop = document.getElementById('rg-xl-backdrop');
      if (backdrop) {
        backdrop.addEventListener('click', function (ev) {
          if (ev.target === backdrop) closeStudio();
        });
      }
      var closeBtn = document.getElementById('rg-xl-close-btn');
      if (closeBtn) closeBtn.addEventListener('click', closeStudio);

      var undoBtn = document.getElementById('rg-xl-undo-btn');
      if (undoBtn) {
        undoBtn.addEventListener('click', function () {
          var prev = history.undo();
          persistPrefs(prev);
          renderStudio();
        });
      }
      var redoBtn = document.getElementById('rg-xl-redo-btn');
      if (redoBtn) {
        redoBtn.addEventListener('click', function () {
          var next = history.redo();
          persistPrefs(next);
          renderStudio();
        });
      }
      var resetBtn = document.getElementById('rg-xl-reset-btn');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          var def = studioCore ? studioCore.createDefaultExcelDesignerConfig(baseColumns) : initialCfg;
          try { localStorage.removeItem(STUDIO_PREFS_KEY); } catch (_e) {}
          history.push(def);
          renderStudio();
        });
      }
      var exportBtn = document.getElementById('rg-xl-export-btn');
      if (exportBtn) {
        exportBtn.addEventListener('click', async function () {
          exportBtn.disabled = true;
          try {
            await exportWorkbook(sheetsConfig, filename || 'rental-gate-report.xlsx', Object.assign({}, opts, { designerConfig: history.current() }));
            closeStudio();
            if (root.RGApp && typeof root.RGApp.showToast === 'function') {
              root.RGApp.showToast(isEn ? 'Customized Excel workbook exported.' : 'تم تصدير ملف Excel المصمم بنجاح.');
            }
          } catch (err) {
            if (root.RGApp && typeof root.RGApp.showToast === 'function') {
              root.RGApp.showToast((err && err.message) || 'تعذر تصدير ملف Excel.', true);
            }
          } finally {
            if (exportBtn && exportBtn.isConnected) exportBtn.disabled = false;
          }
        });
      }

      rootEl.querySelectorAll('[data-xl-tab]').forEach(function (tBtn) {
        tBtn.addEventListener('click', function () {
          activeTab = tBtn.getAttribute('data-xl-tab') || 'presets';
          renderStudio();
        });
      });

      rootEl.querySelectorAll('[data-xl-preset]').forEach(function (pBtn) {
        pBtn.addEventListener('click', function () {
          var pid = pBtn.getAttribute('data-xl-preset');
          var next = studioCore ? studioCore.applyExcelPreset(cfg, pid) : cfg;
          commitConfig(next);
        });
      });

      var saveTplBtn = document.getElementById('rg-xl-save-tpl-btn');
      var tplNameInp = document.getElementById('rg-xl-tpl-name');
      if (saveTplBtn && tplNameInp) {
        saveTplBtn.addEventListener('click', function () {
          var name = String(tplNameInp.value || '').trim();
          if (!name) return;
          if (studioCore) {
            savedTemplates = studioCore.upsertSavedTemplate(savedTemplates, { name: name, config: cfg });
            writeJsonStorage(STUDIO_TEMPLATES_KEY, savedTemplates);
          }
          renderStudio();
        });
      }
      rootEl.querySelectorAll('[data-xl-apply-tpl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var tid = btn.getAttribute('data-xl-apply-tpl');
          var found = savedTemplates.find(function (t) { return t.id === tid; });
          if (found && found.config) {
            var merged = Object.assign({}, found.config, { columns: cfg.columns });
            commitConfig(merged);
          }
        });
      });
      rootEl.querySelectorAll('[data-xl-del-tpl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var tid = btn.getAttribute('data-xl-del-tpl');
          if (studioCore) {
            savedTemplates = studioCore.deleteSavedTemplate(savedTemplates, tid);
            writeJsonStorage(STUDIO_TEMPLATES_KEY, savedTemplates);
          }
          renderStudio();
        });
      });

      var showAllBtn = document.getElementById('rg-xl-cols-show-all');
      if (showAllBtn) {
        showAllBtn.addEventListener('click', function () {
          var next = Object.assign({}, cfg, {
            columns: (cfg.columns || []).map(function (c) { return Object.assign({}, c, { visible: true }); })
          });
          commitConfig(next);
        });
      }

      rootEl.querySelectorAll('[data-xl-col-vis]').forEach(function (chk) {
        chk.addEventListener('change', function () {
          var key = chk.getAttribute('data-xl-col-vis');
          var visibleCount = (cfg.columns || []).filter(function (c) {
            return c.key === key ? chk.checked : c.visible !== false;
          }).length;
          if (visibleCount === 0) {
            chk.checked = true;
            return;
          }
          var next = Object.assign({}, cfg, {
            columns: (cfg.columns || []).map(function (c) {
              return c.key === key ? Object.assign({}, c, { visible: chk.checked }) : c;
            })
          });
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-col-align]').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var key = sel.getAttribute('data-xl-col-align');
          var next = Object.assign({}, cfg, {
            columns: (cfg.columns || []).map(function (c) {
              return c.key === key ? Object.assign({}, c, { align: sel.value }) : c;
            })
          });
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-col-width]').forEach(function (inp) {
        inp.addEventListener('change', function () {
          var key = inp.getAttribute('data-xl-col-width');
          var w = inp.value ? Math.max(8, Math.min(80, Number(inp.value))) : null;
          var next = Object.assign({}, cfg, {
            columns: (cfg.columns || []).map(function (c) {
              return c.key === key ? Object.assign({}, c, { width: w }) : c;
            })
          });
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-col-move]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var key = btn.getAttribute('data-xl-col-key');
          var dir = btn.getAttribute('data-xl-col-move');
          if (studioCore) {
            var reordered = studioCore.moveColumnByStep(cfg.columns, key, dir);
            commitConfig(Object.assign({}, cfg, { columns: reordered }));
          }
        });
      });

      var draggedColKey = '';
      rootEl.querySelectorAll('.rg-xl-col-row[draggable="true"]').forEach(function (rowEl) {
        rowEl.addEventListener('dragstart', function (ev) {
          draggedColKey = rowEl.getAttribute('data-xl-col-key') || '';
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try { ev.dataTransfer.setData('text/plain', draggedColKey); } catch (_e) {}
          }
        });
        rowEl.addEventListener('dragover', function (ev) {
          if (!draggedColKey) return;
          ev.preventDefault();
          rowEl.classList.add('is-drop-target');
        });
        rowEl.addEventListener('dragleave', function () {
          rowEl.classList.remove('is-drop-target');
        });
        rowEl.addEventListener('drop', function (ev) {
          ev.preventDefault();
          rowEl.classList.remove('is-drop-target');
          var targetKey = rowEl.getAttribute('data-xl-col-key') || '';
          if (draggedColKey && targetKey && draggedColKey !== targetKey && studioCore) {
            var reordered = studioCore.reorderColumns(cfg.columns, draggedColKey, targetKey);
            draggedColKey = '';
            commitConfig(Object.assign({}, cfg, { columns: reordered }));
          }
          draggedColKey = '';
        });
      });

      rootEl.querySelectorAll('[data-xl-color]').forEach(function (cp) {
        cp.addEventListener('change', function () {
          var key = cp.getAttribute('data-xl-color');
          var next = Object.assign({}, cfg);
          next[key] = cp.value;
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-num]').forEach(function (inp) {
        inp.addEventListener('change', function () {
          var key = inp.getAttribute('data-xl-num');
          var next = Object.assign({}, cfg);
          next[key] = Number(inp.value || 10.5);
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-density]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          commitConfig(Object.assign({}, cfg, { rowDensity: btn.getAttribute('data-xl-density') }));
        });
      });

      rootEl.querySelectorAll('[data-xl-select]').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var key = sel.getAttribute('data-xl-select');
          var next = Object.assign({}, cfg);
          next[key] = key === 'paperSize' ? Number(sel.value) : sel.value;
          commitConfig(next);
        });
      });

      rootEl.querySelectorAll('[data-xl-bool]').forEach(function (chk) {
        chk.addEventListener('change', function () {
          var key = chk.getAttribute('data-xl-bool');
          var next = Object.assign({}, cfg);
          next[key] = Boolean(chk.checked);
          commitConfig(next);
        });
      });
    }

    session.keyHandler = function (ev) {
      if (activeStudio !== session) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeStudio();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z') {
        if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/i.test(ev.target.tagName)) return;
        ev.preventDefault();
        var prev = history.undo();
        persistPrefs(prev);
        renderStudio();
      } else if ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'y' || (ev.shiftKey && ev.key.toLowerCase() === 'z'))) {
        if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/i.test(ev.target.tagName)) return;
        ev.preventDefault();
        var nxt = history.redo();
        persistPrefs(nxt);
        renderStudio();
      }
    };
    document.addEventListener('keydown', session.keyHandler);
    renderStudio();
    return Promise.resolve({ studioOpened: true });
  }

  return {
    BRAND: BRAND,
    isNotesOrLongColumn: isNotesOrLongColumn,
    isLtrColumn: isLtrColumn,
    isSummableNumericColumn: isSummableNumericColumn,
    preserveMultilineText: preserveMultilineText,
    estimateWrappedLineCount: estimateWrappedLineCount,
    computeColumnWidth: computeColumnWidth,
    buildWorkbook: buildWorkbook,
    ensureExcelJsLoaded: ensureExcelJsLoaded,
    exportWorkbook: exportWorkbook,
    openStudio: openStudio,
    closeStudio: closeStudio,
    isStudioOpen: isStudioOpen
  };
}));
