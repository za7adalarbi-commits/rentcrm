import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const core = require('../assets/js/core.js');
const studioCore = require('../assets/js/studioCore.js');
const excelDesigner = require('../assets/js/excelDesigner.js');

const ROOT = path.resolve(import.meta.dirname, '..');

test('studioCore exposes 6 Excel presets & applies preset styles without mutating column configuration', () => {
  assert.equal(studioCore.EXCEL_PRESETS.length, 6);
  const ids = studioCore.EXCEL_PRESETS.map((p: { id: string }) => p.id);
  assert.deepEqual(ids, [
    'executive_report',
    'financial_report',
    'reservations_report',
    'fleet_report',
    'customer_report',
    'minimal_clean'
  ]);

  const base = studioCore.createDefaultExcelDesignerConfig([
    { key: 'a', label: 'A', width: 22 },
    { key: 'b', label: 'B', visible: false }
  ]);
  assert.equal(base.bannerColor, '#D9232A');
  assert.equal(base.headerColor, '#303030');

  const updated = studioCore.applyExcelPreset(base, 'financial_report');
  assert.equal(updated.presetId, 'financial_report');
  assert.equal(updated.bannerColor, '#303030');
  assert.equal(updated.rowDensity, 'compact');
  assert.equal(updated.columns.length, 2);
  assert.equal(updated.columns[1].visible, false);
});

test('studioCore.createUndoHistory supports push, undo, redo, no-op dedup, and reset', () => {
  const hist = studioCore.createUndoHistory({ step: 1, banner: '#D9232A' }, 10);
  assert.equal(hist.canUndo(), false);
  assert.equal(hist.canRedo(), false);

  // Duplicate state push is ignored
  hist.push({ step: 1, banner: '#D9232A' });
  assert.equal(hist.canUndo(), false);

  hist.push({ step: 2, banner: '#303030' });
  hist.push({ step: 3, banner: '#1E293B' });
  assert.equal(hist.canUndo(), true);
  assert.equal(hist.current().step, 3);

  const afterUndo = hist.undo();
  assert.equal(afterUndo.step, 2);
  assert.equal(hist.canRedo(), true);

  const afterRedo = hist.redo();
  assert.equal(afterRedo.step, 3);
  assert.equal(hist.canRedo(), false);

  hist.reset({ step: 1, banner: '#D9232A' });
  assert.equal(hist.canUndo(), false);
  assert.equal(hist.canRedo(), false);
});

test('studioCore reorders, steps, and manages saved templates cleanly', () => {
  const cols = [
    { key: 'num', label: 'رقم' },
    { key: 'name', label: 'اسم' },
    { key: 'amount', label: 'مبلغ' }
  ];
  const reordered = studioCore.reorderColumns(cols, 'amount', 'num');
  assert.deepEqual(reordered.map((c: { key: string }) => c.key), ['amount', 'num', 'name']);

  const stepped = studioCore.moveColumnByStep(reordered, 'num', 'up');
  assert.deepEqual(stepped.map((c: { key: string }) => c.key), ['num', 'amount', 'name']);

  let saved: unknown[] = [];
  saved = studioCore.upsertSavedTemplate(saved, { id: 't1', name: 'Financial Q4', config: { presetId: 'financial_report' } });
  saved = studioCore.upsertSavedTemplate(saved, { id: 't2', name: 'Fleet Monthly', config: { presetId: 'fleet_report' } });
  assert.equal(saved.length, 2);
  assert.equal(studioCore.normalizeSavedTemplates(saved).length, 2);

  const afterDel = studioCore.deleteSavedTemplate(saved, 't1');
  assert.equal(afterDel.length, 1);
  assert.equal((afterDel[0] as { id: string }).id, 't2');
});

test('studioCore.filterCommandItems supports bilingual ranking and numeric booking/ID lookup suggestions', () => {
  const catalog = [
    { id: 'nav-res', group: 'Nav', title: 'الحجوزات', subtitle: 'Reservations grid', keywords: 'bookings' },
    { id: 'nav-cust', group: 'Nav', title: 'العملاء', subtitle: 'Customers directory', keywords: 'clients' }
  ];
  const byTitle = studioCore.filterCommandItems(catalog, 'الحجوز', 'ar');
  assert.equal(byTitle[0].id, 'nav-res');

  const dynNum = studioCore.filterCommandItems(catalog, '#104590', 'en');
  const actionTypes = dynNum.map((x: { actionType?: string }) => x.actionType);
  assert.ok(actionTypes.includes('search-res'));
  assert.ok(actionTypes.includes('id-lookup'));
});

test('studioCore.computeKanbanDropUpdate & buildPdfPageThumbnailsMeta validate state transitions and thumbnails', () => {
  const validStatuses = ['جديدة', 'قيد المعالجة', 'تم الحل'];
  assert.deepEqual(
    studioCore.computeKanbanDropUpdate('جديدة', 'تم الحل', validStatuses),
    { valid: true, changed: true, nextStatus: 'تم الحل' }
  );
  assert.deepEqual(
    studioCore.computeKanbanDropUpdate('جديدة', 'جديدة', validStatuses),
    { valid: true, changed: false, nextStatus: 'جديدة' }
  );
  assert.deepEqual(
    studioCore.computeKanbanDropUpdate('جديدة', 'ملغى_ممنوع', validStatuses),
    { valid: false, changed: false, nextStatus: 'جديدة' }
  );

  const thumbs = studioCore.buildPdfPageThumbnailsMeta(['img1', 'img2', 'img3'], 2, 'ar');
  assert.equal(thumbs.length, 3);
  assert.equal(thumbs[1].isActive, true);
  assert.equal(thumbs[1].label, 'صفحة 2');
  assert.equal(thumbs[0].isActive, false);
});

test('RGExcelDesigner.buildWorkbook applies designerConfig overrides when provided while keeping defaults intact', () => {
  const headers = [
    { key: 'reservationNumber', label: 'رقم الحجز', formatType: 'ltr' },
    { key: 'customerName', label: 'العميل' },
    { key: 'totalAmount', label: 'الإجمالي', formatType: 'number', summable: true }
  ];
  const rows = [
    { reservationNumber: 'RG-2001', customerName: 'سالم الدوسري', totalAmount: 950 }
  ];

  // Default untouched workbook still uses official brand Red & Charcoal
  const defaultWb = excelDesigner.buildWorkbook(
    ExcelJS,
    [{ name: 'Default', title: 'افتراضي', headers, rows }],
    { lang: 'ar' },
    core
  );
  const wsDef = defaultWb.worksheets[0];
  assert.equal(wsDef.getCell(1, 1).fill.fgColor.argb, 'FFD9232A');

  // Custom Studio designerConfig reorders columns, hides customerName, omits summary, customizes colors & portrait orientation
  const customConfig = studioCore.createDefaultExcelDesignerConfig(headers, {
    bannerColor: '#1E293B',
    headerColor: '#0F172A',
    orientation: 'portrait',
    showSummaryRibbon: false,
    showTotalsRow: false,
    columns: [
      { key: 'totalAmount', label: 'الإجمالي', visible: true, width: 20, align: 'center', formatType: 'number' },
      { key: 'customerName', label: 'العميل', visible: false },
      { key: 'reservationNumber', label: 'رقم الحجز', visible: true, width: 18, align: 'left', formatType: 'ltr' }
    ]
  });

  const customWb = excelDesigner.buildWorkbook(
    ExcelJS,
    [{
      name: 'StudioSheet',
      title: 'تقرير مخصص',
      summaryItems: [{ label: 'العدد', value: 1 }],
      headers,
      rows
    }],
    { lang: 'ar', designerConfig: customConfig },
    core
  );
  const wsCust = customWb.worksheets[0];
  assert.equal(wsCust.getCell(1, 1).fill.fgColor.argb, 'FF1E293B');
  assert.equal(wsCust.pageSetup.orientation, 'portrait');
  // Because summary ribbon was disabled, Header is at row 4 instead of 5
  assert.equal(wsCust.views[0].ySplit, 4);
  // Only 2 visible columns, reordered (totalAmount first, reservationNumber second)
  assert.equal(wsCust.columnCount, 2);
  assert.equal(wsCust.getCell(4, 1).value, 'الإجمالي');
  assert.equal(wsCust.getCell(4, 2).value, 'رقم الحجز');
  // No totals row appended when showTotalsRow is false (4 header + 1 data = 5)
  assert.equal(wsCust.rowCount, 5);
});

test('Unified export menu, 3-Zone PDF studio, and mirror pairs remain synchronized', () => {
  const exportMenuSrc = fs.readFileSync(path.join(ROOT, 'assets/js/exportMenu.js'), 'utf8');
  assert.ok(exportMenuSrc.includes('rg-export-opt-excel-studio'));
  assert.ok(exportMenuSrc.includes('excel-studio'));

  const pdfPreviewSrc = fs.readFileSync(path.join(ROOT, 'assets/js/pdfPreview.js'), 'utf8');
  assert.ok(pdfPreviewSrc.includes('rg-pdf-outline-panel'));
  assert.ok(pdfPreviewSrc.includes('rg-pdf-fullscreen-btn'));

  const pdfCtrlSrc = fs.readFileSync(path.join(ROOT, 'assets/js/pdfControls.js'), 'utf8');
  assert.ok(pdfCtrlSrc.includes('rg-pdf-template-bar'));

  assert.equal(
    fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/assets/js/app.js'), 'utf8'),
    'assets/js/app.js must stay synced with src/assets/js/app.js'
  );
  assert.equal(
    fs.readFileSync(path.join(ROOT, 'assets/js/employees.js'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/assets/js/employees.js'), 'utf8'),
    'assets/js/employees.js must stay synced with src/assets/js/employees.js'
  );
  assert.equal(
    fs.readFileSync(path.join(ROOT, 'assets/js/core.js'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'backend/coreBridge.cjs'), 'utf8'),
    'assets/js/core.js must stay synced with backend/coreBridge.cjs'
  );

  const dashSrc = fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8');
  assert.ok(dashSrc.includes('#dash-kpis-hero .kpi-hero-card'));
  assert.ok(dashSrc.includes('forceRepaint: !isShellMounted'));
});

test('studioCore 3D drag physics tracks velocity, directional tilt, FLIP deltas, and honest AI availability', () => {
  const vRight = studioCore.smoothDragVelocity(0, 0, 20, -10, 16, 0.5);
  assert.ok(vRight.vx > 0);
  assert.ok(vRight.vy < 0);

  const physRight = studioCore.computeDragTiltPhysics(vRight.vx, vRight.vy, { isPickingUp: true, isEn: true });
  assert.ok(physRight.rotateY > 0);
  assert.ok(physRight.rotateX > 0);
  assert.ok(physRight.shadowX < 0);
  assert.ok(physRight.scale >= 1.03 && physRight.scale <= 1.06);
  assert.ok(physRight.tiltCss.includes('perspective(1100px)'));

  const extreme = studioCore.computeDragTiltPhysics(120, 120, {});
  assert.ok(extreme.rotateY <= 12.5);
  assert.ok(extreme.rotateX >= -10.5);
  assert.ok(extreme.rotateZ <= 4.8);

  const reduced = studioCore.computeDragTiltPhysics(15, 10, { reducedMotion: true });
  assert.equal(reduced.rotateX, 0);
  assert.equal(reduced.rotateY, 0);
  assert.equal(reduced.rotateZ, 0);
  assert.equal(reduced.scale, 1.01);

  const deltas = studioCore.computeFlipDeltas(
    { a: { left: 100, top: 200 }, b: { left: 400, top: 200 } },
    { a: { left: 400, top: 200 }, b: { left: 400, top: 200 } }
  );
  assert.deepEqual(deltas, { a: { dx: -300, dy: 0 } });

  assert.ok(Array.isArray(studioCore.SIDEBAR_INTELLIGENCE_ITEMS));
  assert.equal(
    studioCore.SIDEBAR_INTELLIGENCE_ITEMS.some((x: { id: string }) => x.id === 'intel_ai_triage'),
    false,
    'Smart Classification Assistant must be completely removed'
  );
  assert.equal(studioCore.SIDEBAR_INTELLIGENCE_ITEMS.length, 3);
  studioCore.SIDEBAR_INTELLIGENCE_ITEMS.forEach((item: { available: boolean }) => {
    assert.equal(item.available, true);
  });
});

