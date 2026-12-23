import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { crmCore } from '../backend/auth';
import {
  AUTO_SYNC_MODES,
  normalizeAutoSyncConfig,
  normalizeAutoSyncMode,
  toCanonicalSyncLifecycleState
} from '../backend/autoSyncLogic';
import { ingestCreatedChunkTx } from '../backend/createdWorkflow';
import { type DbExecutor, type QueryResult, type QueryResultRow } from '../backend/db';
import { EXPECTED_MIGRATION_IDS } from '../backend/healthCenter';
import { getDashboard, getSettings, getSyncStatus, updateSettings } from '../backend/queries';
import { pullFromRentalGateDirect } from '../backend/syncService';

function createAuditMockDb(): DbExecutor & { state: Record<string, any[]> } {
  const state: Record<string, any[]> = {
    employees: [
      {
        id: 'EMP_ADMIN',
        name: 'المدير العام',
        username: 'admin',
        role: 'general_manager',
        status: 'active',
        permissions: [] as string[],
        phone: '0500000001'
      },
      {
        id: 'EMP_1',
        name: 'موظف المتابعة',
        username: 'agent1',
        role: 'agent',
        status: 'active',
        permissions: {},
        phone: '0500000002'
      }
    ],
    users: [],
    sessions: [],
    settings: [
      { key: 'auto_sync_enabled', value: 'true', updated_at: '2026-12-14T10:00:00.000Z' },
      { key: 'auto_sync_mode', value: 'fetch_new_and_update_existing', updated_at: '2026-12-14T10:00:00.000Z' },
      { key: 'auto_sync_interval_seconds', value: '300', updated_at: '2026-12-14T10:00:00.000Z' },
      { key: 'excluded_statuses', value: '[]', updated_at: '2026-12-14T10:00:00.000Z' }
    ],
    roles: [],
    permissions: [],
    reservations: [],
    extensions: [],
    follow_ups: [],
    follow_up_history: [],
    problems: [],
    issues: [],
    problem_updates: [],
    activity_log: [],
    notifications: [],
    sync_log: [],
    sync_checkpoints: [],
    sync_worker_state: [
      {
        id: 'primary',
        auto_sync_enabled: true,
        auto_sync_mode: 'fetch_new_and_update_existing',
        interval_seconds: 300,
        interval_value: 5,
        interval_unit: 'minutes',
        interval_hours: 0,
        interval_minutes: 5,
        batch_size: 500,
        overlap_minutes: 10,
        reconcile_interval_minutes: 60,
        is_syncing: false,
        status: 'running',
        canonical_status: 'Idle',
        active_phase: 'idle',
        last_successful_run_id: 'RUN_PREV_OK',
        last_successful_at: '2026-12-14T10:00:00.000Z'
      }
    ],
    sync_locks: [],
    created_reservation_history: [],
    customers: [],
    sheets_mirror_outbox: [],
    error_logs: []
  };
  const savepoints = new Map<string, string>();

  function makeExecutor(targetState: Record<string, any[]>): DbExecutor {
    async function query<T extends QueryResultRow = QueryResultRow>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const upper = sql.replace(/\s+/g, ' ').trim().toUpperCase();

      if (upper.startsWith('SAVEPOINT ')) {
        savepoints.set(upper.slice('SAVEPOINT '.length), JSON.stringify(targetState));
        return { rows: [], rowCount: 0 };
      }
      if (upper.startsWith('ROLLBACK TO SAVEPOINT ')) {
        const sp = upper.slice('ROLLBACK TO SAVEPOINT '.length);
        const snap = savepoints.get(sp);
        if (snap) {
          const parsed = JSON.parse(snap);
          Object.keys(parsed).forEach((k) => {
            targetState[k] = parsed[k];
          });
        }
        return { rows: [], rowCount: 0 };
      }
      if (upper.startsWith('RELEASE SAVEPOINT ')) {
        savepoints.delete(upper.slice('RELEASE SAVEPOINT '.length));
        return { rows: [], rowCount: 0 };
      }

      if (upper.includes('FROM SYNC_LOCKS') || upper.includes('INTO SYNC_LOCKS') || upper.includes('UPDATE SYNC_LOCKS')) {
        if (upper.startsWith('INSERT INTO SYNC_LOCKS')) {
          targetState.sync_locks = [{ lock_name: params[0], owner_id: params[1], run_id: params[2] || '' }];
        }
        return { rows: [{ lock_name: params[0] || 'rental_gate_sync' }] as unknown as T[], rowCount: 1 };
      }

      if (upper.startsWith('SELECT KEY, VALUE FROM SETTINGS') || upper.startsWith('SELECT * FROM SETTINGS')) {
        return { rows: targetState.settings.map((s) => ({ ...s })) as unknown as T[], rowCount: targetState.settings.length };
      }
      if (upper.startsWith('SELECT VALUE FROM SETTINGS WHERE KEY =')) {
        const hit = targetState.settings.find((s) => s.key === String(params[0]));
        return { rows: hit ? ([{ value: hit.value }] as unknown as T[]) : [], rowCount: hit ? 1 : 0 };
      }
      if (upper.startsWith('INSERT INTO SETTINGS')) {
        const k = String(params[0] ?? '');
        const v = String(params[1] ?? '');
        if (k) {
          const idx = targetState.settings.findIndex((s) => s.key === k);
          if (idx >= 0) targetState.settings[idx] = { key: k, value: v, updated_at: new Date().toISOString() };
          else targetState.settings.push({ key: k, value: v, updated_at: new Date().toISOString() });
        }
        return { rows: [], rowCount: 1 };
      }

      if (upper.includes('FROM SYNC_WORKER_STATE')) {
        return { rows: targetState.sync_worker_state.map((w) => ({ ...w })) as unknown as T[], rowCount: targetState.sync_worker_state.length };
      }
      if (upper.startsWith('INSERT INTO SYNC_WORKER_STATE')) {
        if (!targetState.sync_worker_state.length) {
          targetState.sync_worker_state = [{ id: 'primary', auto_sync_enabled: true, auto_sync_mode: 'fetch_new_and_update_existing', interval_seconds: 300 }];
        }
        return { rows: [{ ...targetState.sync_worker_state[0] }] as unknown as T[], rowCount: 1 };
      }
      if (upper.startsWith('UPDATE SYNC_WORKER_STATE')) {
        const w = targetState.sync_worker_state[0] || { id: 'primary' };
        if (upper.includes('AUTO_SYNC_MODE = $7')) {
          w.status = String(params[0] || w.status || 'running');
          w.auto_sync_enabled = Boolean(params[1]);
          w.interval_seconds = Number(params[2] || 300);
          w.interval_value = Number(params[3] || 5);
          w.interval_unit = String(params[4] || 'minutes');
          w.next_run_at = params[5] || null;
          w.auto_sync_mode = normalizeAutoSyncMode(params[6]);
        } else if (upper.includes('CANONICAL_STATUS = $1')) {
          if (upper.includes('IS_SYNCING = TRUE')) {
            w.is_syncing = true;
            w.canonical_status = String(params[0] || 'Running');
            w.current_run_id = String(params[2] || w.current_run_id || '');
          } else if (upper.includes('IS_SYNCING = FALSE')) {
            w.is_syncing = false;
            w.canonical_status = String(params[0] || 'Completed');
            if (params[14]) w.last_successful_run_id = String(params[14]);
            if (params[15]) w.last_successful_at = String(params[15]);
          }
        }
        targetState.sync_worker_state = [w];
        return { rows: [{ ...w }] as unknown as T[], rowCount: 1 };
      }

      if (upper.includes('FROM SYNC_CHECKPOINTS')) {
        return { rows: targetState.sync_checkpoints.map((c) => ({ ...c })) as unknown as T[], rowCount: targetState.sync_checkpoints.length };
      }
      if (upper.startsWith('INSERT INTO SYNC_CHECKPOINTS')) {
        const row = {
          id: params[0],
          sync_mode: params[1],
          status: params[2],
          checkpoint_ts: params[3],
          current_page: params[4],
          last_error: params[7]
        };
        targetState.sync_checkpoints.push(row);
        return { rows: [row] as unknown as T[], rowCount: 1 };
      }

      if (upper.includes('FROM SYNC_LOG')) {
        return { rows: targetState.sync_log.map((s) => ({ ...s })) as unknown as T[], rowCount: targetState.sync_log.length };
      }
      if (upper.startsWith('INSERT INTO SYNC_LOG')) {
        const entry = {
          id: params[0],
          triggered_by_id: params[1],
          triggered_by_name: params[2],
          status: params[3],
          imported_count: Number(params[4] || 0),
          updated_count: Number(params[5] || 0),
          extensions_count: Number(params[6] || 0),
          pages_fetched: Number(params[7] || 0),
          error_message: params[8] || '',
          duration_ms: Number(params[9] || 0),
          started_at: params[10] || new Date().toISOString(),
          finished_at: params[11] || new Date().toISOString(),
          run_id: '',
          sync_mode: 'hybrid',
          unchanged_count: 0,
          canonical_status: ''
        };
        targetState.sync_log.unshift(entry);
        return { rows: [entry] as unknown as T[], rowCount: 1 };
      }
      if (upper.startsWith('UPDATE SYNC_LOG')) {
        const entry = targetState.sync_log.find((s) => s.id === params[0]);
        if (entry) {
          if (upper.includes('UNCHANGED_COUNT = $3')) {
            entry.sync_mode = String(params[1] || 'hybrid');
            entry.unchanged_count = Number(params[2] || 0);
            entry.canonical_status = String(params[3] || '');
          } else if (upper.includes('RUN_ID = $2')) {
            entry.run_id = String(params[1] || '');
          }
        }
        return { rows: entry ? ([entry] as unknown as T[]) : [], rowCount: entry ? 1 : 0 };
      }

      if (upper.includes('FROM EMPLOYEES')) {
        return { rows: targetState.employees as unknown as T[], rowCount: targetState.employees.length };
      }

      if (upper.startsWith('SELECT 1 FROM RESERVATIONS WHERE SOURCE_RESERVATION_ID')) {
        const sid = String(params[0] || '');
        const hit = targetState.reservations.find((r) => String(r.source_reservation_id || '') === sid && !r.deleted_at);
        return { rows: hit ? ([{ id: hit.id }] as unknown as T[]) : [], rowCount: hit ? 1 : 0 };
      }

      if (upper.includes('FROM RESERVATIONS') && (upper.includes('SOURCE_RESERVATION_ID = ANY') || upper.includes('RESERVATION_NUMBER = ANY') || upper.includes('ID = ANY'))) {
        const p0: string[] = Array.isArray(params[0]) ? params[0].map(String) : [];
        const p1: string[] = Array.isArray(params[1]) ? params[1].map(String) : [];
        const p0Set = new Set(p0);
        const p1Set = new Set(p1);
        const rows = targetState.reservations.filter((r) => {
          if (r.deleted_at) return false;
          const rn = String(r.reservation_number || '');
          const sid = String(r.source_reservation_id || '');
          const rid = String(r.id || '');
          if (upper.includes('RESERVATION_NUMBER = ANY($1') && p0Set.has(rn)) return true;
          if (upper.includes('SOURCE_RESERVATION_ID = ANY($1') && p0Set.has(sid)) return true;
          if (upper.includes('SOURCE_RESERVATION_ID = ANY($2') && p1Set.has(sid)) return true;
          if (upper.includes('RESERVATION_NUMBER = ANY($2') && p1Set.has(rn)) return true;
          if (upper.includes('ID = ANY($2') && p1Set.has(rid)) return true;
          if (upper.includes('ID = ANY($1') && p0Set.has(rid)) return true;
          return false;
        });
        return { rows: rows.map((r) => ({ ...r })) as unknown as T[], rowCount: rows.length };
      }

      if (upper.startsWith('INSERT INTO RESERVATIONS')) {
        if (upper.includes('FROM UNNEST(') && Array.isArray(params[0])) {
          const ids: any[] = params[0] || [];
          const outRows: Array<{ id: string; inserted: boolean }> = [];
          for (let i = 0; i < ids.length; i++) {
            const row = {
              id: params[0][i],
              source_reservation_id: params[1]?.[i] || '',
              reservation_number: params[2]?.[i] || '',
              source_created_at: params[3]?.[i] || '',
              customer_name: params[4]?.[i] || '',
              customer_phone: params[5]?.[i] || '',
              customer_id_number: params[7]?.[i] || '',
              company_name: params[8]?.[i] || '',
              branch_name: params[9]?.[i] || '',
              car_name: params[11]?.[i] || '',
              car_category: params[13]?.[i] || '',
              start_date: params[14]?.[i] || '',
              start_time: params[15]?.[i] || '',
              original_end_date: params[16]?.[i] || '',
              original_end_time: params[17]?.[i] || '',
              end_date: params[18]?.[i] || '',
              end_time: params[19]?.[i] || '',
              extended_until_date: params[20]?.[i] || '',
              extended_until_time: params[21]?.[i] || '',
              extensions_count: Number(params[35]?.[i] || 0),
              total_amount: Number(params[37]?.[i] || 0),
              original_status_code: params[25]?.[i] || '',
              original_status_ar: params[26]?.[i] || '',
              payment_status: params[30]?.[i] || 'غير مدفوع',
              internal_status: params[39]?.[i] || 'تم الإنشاء',
              priority: params[40]?.[i] || 'عادي',
              assigned_employee_ids: [],
              assigned_employee_names: [],
              pinned_note: '',
              has_problem: Boolean(params[47]?.[i]),
              no_answer_count: 0,
              is_source_cancelled: Boolean(params[69]?.[i]),
              is_source_rejected: Boolean(params[70]?.[i]),
              rcc_status: params[71]?.[i] || '',
              rcc_reason: params[72]?.[i] || '',
              row_version: 1,
              deleted_at: null,
              created_workflow_state: '',
              created_at: params[48]?.[i] || new Date().toISOString(),
              updated_at: params[49]?.[i] || new Date().toISOString()
            };
            const existingIdx = targetState.reservations.findIndex(
              (r) =>
                (row.reservation_number && r.reservation_number === row.reservation_number) ||
                (row.source_reservation_id && r.source_reservation_id === row.source_reservation_id) ||
                r.id === row.id
            );
            if (existingIdx >= 0) {
              const cur = targetState.reservations[existingIdx];
              targetState.reservations[existingIdx] = {
                ...cur,
                total_amount: row.total_amount,
                extended_until_date: row.extended_until_date,
                original_status_code: row.original_status_code,
                original_status_ar: row.original_status_ar,
                row_version: Number(cur.row_version || 1) + 1,
                updated_at: new Date().toISOString()
              };
              outRows.push({ id: cur.id, inserted: false });
            } else {
              targetState.reservations.push(row);
              outRows.push({ id: row.id, inserted: true });
            }
          }
          return { rows: outRows as unknown as T[], rowCount: outRows.length };
        }

        const row = {
          id: params[0],
          reservation_number: params[1],
          source_reservation_id: params[2],
          reference_number: params[3] || '',
          customer_name: params[4],
          customer_phone: params[5],
          customer_id_number: params[6] || '',
          company_name: params[7],
          branch_name: params[8],
          car_name: params[9],
          car_category: params[10] || '',
          start_date: params[11],
          start_time: params[12] || '',
          end_date: params[13],
          end_time: params[14] || '',
          original_end_date: params[15] || params[13],
          original_end_time: params[16] || params[14] || '',
          extended_until_date: params[17] || '',
          extended_until_time: params[18] || '',
          extensions_count: Number(params[19] || 0),
          total_amount: Number(params[20] || 0),
          payment_status: params[21] || 'غير مدفوع',
          original_status_code: params[22] || '',
          original_status_ar: params[23] || '',
          internal_status: params[24] || 'تم الإنشاء',
          is_source_cancelled: Boolean(params[25]),
          is_source_rejected: Boolean(params[26]),
          cancelled_at: params[27] || '',
          cancellation_reason: params[28] || '',
          rejected_at: params[29] || '',
          rejection_reason: params[30] || '',
          priority: params[31] || 'عادي',
          assigned_employee_ids: [],
          assigned_employee_names: [],
          pinned_note: '',
          has_problem: false,
          no_answer_count: 0,
          row_version: 1,
          deleted_at: null,
          source_created_at: params[35] || '',
          created_workflow_state: upper.includes("'CREATED'") ? 'created' : '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        const existingIdx = targetState.reservations.findIndex(
          (r) =>
            (row.source_reservation_id && r.source_reservation_id === row.source_reservation_id) ||
            r.id === row.id
        );
        if (existingIdx >= 0) {
          const cur = targetState.reservations[existingIdx];
          targetState.reservations[existingIdx] = {
            ...cur,
            total_amount: row.total_amount,
            extended_until_date: row.extended_until_date,
            original_status_code: row.original_status_code,
            original_status_ar: row.original_status_ar,
            row_version: Number(cur.row_version || 1) + 1,
            updated_at: new Date().toISOString()
          };
          return { rows: [{ id: cur.id, was_inserted: false, inserted: false }] as unknown as T[], rowCount: 1 };
        }
        targetState.reservations.push(row);
        return { rows: [{ id: row.id, was_inserted: true, inserted: true }] as unknown as T[], rowCount: 1 };
      }

      if (upper.startsWith('UPDATE RESERVATIONS SET')) {
        // Check if it is an update in pullFromRentalGateDirect (preserving internal CRM fields)
        const targetId = String(params[params.length - 1] || params[0] || '');
        const idx = targetState.reservations.findIndex((r) => r.id === targetId);
        if (idx >= 0) {
          const cur = targetState.reservations[idx];
          if (params.length >= 20) {
            targetState.reservations[idx] = {
              ...cur,
              customer_name: params[2] ?? cur.customer_name,
              start_date: params[9] ?? cur.start_date,
              end_date: params[11] ?? cur.end_date,
              extended_until_date: params[15] ?? cur.extended_until_date,
              total_amount: params[18] !== undefined ? Number(params[18]) : cur.total_amount,
              original_status_code: params[20] ?? cur.original_status_code,
              original_status_ar: params[21] ?? cur.original_status_ar,
              row_version: Number(cur.row_version || 1) + 1,
              updated_at: new Date().toISOString()
            };
          }
          return { rows: [{ ...targetState.reservations[idx] }] as unknown as T[], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      // Dashboard Created Queue query with Riyadh TZ bounds
      if (upper.includes("CREATED_WORKFLOW_STATE, '') IN ('CREATED', 'CLAIMED')") && upper.includes('TOTAL_CNT')) {
        let rows = targetState.reservations.filter(
          (r) => !r.deleted_at && ['created', 'claimed'].includes(String(r.created_workflow_state || ''))
        );
        if (upper.includes('CREATED_AT >=') && params.length > 1) {
          const dFrom = crmCore.toRiyadhDateStr(params[1]);
          const dTo = crmCore.toRiyadhDateStr(params[2] || params[1]);
          rows = rows.filter((r) => {
            const ry = crmCore.toRiyadhDateStr(r.created_at);
            return (!dFrom || ry >= dFrom) && (!dTo || ry <= dTo);
          });
        }
        return {
          rows: [{
            total_cnt: rows.length,
            unclaimed_cnt: rows.filter((r) => !r.created_claimed_by_id).length,
            my_claimed_cnt: 0,
            team_claimed_cnt: rows.filter((r) => Boolean(r.created_claimed_by_id)).length
          }] as unknown as T[],
          rowCount: 1
        };
      }

      if (upper.includes('FROM RESERVATIONS R') && upper.includes('TOTAL_CNT')) {
        const all = targetState.reservations.filter((r) => !r.deleted_at);
        const nonCreated = all.filter((r) => !['created', 'claimed'].includes(String(r.created_workflow_state || '')));
        return {
          rows: [{
            total_cnt: nonCreated.length,
            active_cnt: nonCreated.filter((r) => !r.is_source_rejected && !r.is_source_cancelled).length,
            today_cnt: 0,
            cancelled_cnt: nonCreated.filter((r) => r.is_source_cancelled).length,
            rejected_cnt: nonCreated.filter((r) => r.is_source_rejected).length
          }] as unknown as T[],
          rowCount: 1
        };
      }

      if (upper.includes('FROM RESERVATIONS') && upper.includes('SELECT COUNT')) {
        return { rows: [{ cnt: targetState.reservations.length, eligible_cnt: targetState.reservations.length }] as unknown as T[], rowCount: 1 };
      }

      if (upper.includes('FROM RESERVATIONS')) {
        return { rows: targetState.reservations.filter((r) => !r.deleted_at) as unknown as T[], rowCount: targetState.reservations.length };
      }

      return { rows: [], rowCount: 0 };
    }

    const exec: DbExecutor = {
      query,
      async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
        const snap = JSON.stringify(targetState);
        try {
          return await fn(makeExecutor(targetState));
        } catch (err) {
          const parsed = JSON.parse(snap);
          Object.keys(parsed).forEach((k) => {
            targetState[k] = parsed[k];
          });
          throw err;
        }
      }
    };
    return exec;
  }

  const root = makeExecutor(state);
  return {
    state,
    query: root.query,
    withTransaction: root.withTransaction
  };
}

test('1. Riyadh timezone (Asia/Riyadh) boundaries & selectable dateField filtering across core helpers', () => {
  // 2026-12-14T21:30:00.000Z = 2026-12-15 00:30:00 in Asia/Riyadh (UTC+3)
  assert.equal(crmCore.toRiyadhDateStr('2026-12-14T21:30:00.000Z'), '2026-12-15');
  assert.equal(crmCore.toRiyadhDateStr('2026-12-14T20:59:59.000Z'), '2026-12-14');

  const booking = {
    id: 'RES_TZ_1',
    reservationNumber: 'TZ-100',
    startDate: '2026-12-20',
    endDate: '2026-12-22',
    extendedUntilDate: '2026-12-25',
    sourceCreatedAt: '2026-12-13T22:00:00.000Z', // 2026-12-14 01:00 Riyadh
    createdAt: '2026-12-14T21:30:00.000Z',       // 2026-12-15 00:30 Riyadh
    lastUpdatedAt: '2026-12-15T21:15:00.000Z',   // 2026-12-16 00:15 Riyadh
    rejectedAt: '2026-12-16T22:00:00.000Z',      // 2026-12-17 01:00 Riyadh
    internalStatus: 'تم الحجز',
    createdWorkflowState: ''
  };

  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'start_date'), '2026-12-20');
  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'end_date'), '2026-12-25');
  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'source_created_at'), '2026-12-14');
  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'created_at'), '2026-12-15');
  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'updated_at'), '2026-12-16');
  assert.equal(crmCore.resolveReservationDateFieldValue(booking, 'action_at', 'rejected'), '2026-12-17');

  assert.equal(crmCore.matchReservationDateRange(booking, '2026-12-15', '2026-12-15', 'created_at', 'all'), true);
  assert.equal(crmCore.matchReservationDateRange(booking, '2026-12-14', '2026-12-14', 'created_at', 'all'), false);
  assert.equal(crmCore.matchReservationDateRange(booking, '2026-12-14', '2026-12-14', 'source_created_at', 'all'), true);
  assert.equal(crmCore.matchReservationDateRange(booking, '2026-12-25', '2026-12-25', 'end_date', 'all'), true);
});

test('2. Strict lifecycle separation: All includes Created, Active excludes Created/Inactive, Rejected ignores placeholder rccStatus', () => {
  const rows = [
    {
      id: 'R_ACT',
      reservationNumber: 'A1',
      internalStatus: 'تم الحجز',
      originalStatusCode: 'CONFIRMED',
      createdWorkflowState: '',
      rccStatus: 'null'
    },
    {
      id: 'R_CRE',
      reservationNumber: 'C1',
      internalStatus: 'تم الإنشاء',
      originalStatusCode: 'CREATED',
      createdWorkflowState: 'created'
    },
    {
      id: 'R_CAN',
      reservationNumber: 'X1',
      internalStatus: 'تم الإلغاء',
      originalStatusCode: 'CANCELLED',
      isSourceCancelled: true,
      createdWorkflowState: ''
    },
    {
      id: 'R_REJ',
      reservationNumber: 'J1',
      internalStatus: 'مرفوض',
      originalStatusCode: 'DECLINED',
      isSourceRejected: true,
      createdWorkflowState: ''
    },
    {
      id: 'R_RCC',
      reservationNumber: 'J2',
      internalStatus: 'تم الحجز',
      originalStatusCode: 'FINISHED',
      rccStatus: 'COMPANY_CHANGED',
      createdWorkflowState: ''
    }
  ];

  // R_ACT has rccStatus='null' placeholder -> must NOT be in Rejected tab
  assert.equal(crmCore.isInRejectedTab(rows[0]), false);
  assert.equal(crmCore.isInRejectedTab(rows[4]), true);

  const allRes = crmCore.filterReservations(rows, [], { lifecycle: 'all' }, { role: 'supervisor' });
  assert.deepEqual(allRes.map((r: any) => r.id).sort(), ['R_ACT', 'R_CAN', 'R_CRE', 'R_RCC', 'R_REJ']);

  const actRes = crmCore.filterReservations(rows, [], { lifecycle: 'active' }, { role: 'supervisor' });
  assert.deepEqual(actRes.map((r: any) => r.id).sort(), ['R_ACT', 'R_RCC']);

  const rejRes = crmCore.filterReservations(rows, [], { lifecycle: 'rejected' }, { role: 'supervisor' });
  assert.deepEqual(rejRes.map((r: any) => r.id).sort(), ['R_RCC', 'R_REJ']);

  const canRes = crmCore.filterReservations(rows, [], { lifecycle: 'cancelled' }, { role: 'supervisor' });
  assert.deepEqual(canRes.map((r: any) => r.id), ['R_CAN']);
});

test('3. Auto-sync mode normalization, Created workflow Mode 1 skip-new guard, and canonical status states', () => {
  assert.equal(AUTO_SYNC_MODES.FETCH_NEW_AND_UPDATE_EXISTING, 'fetch_new_and_update_existing');
  assert.equal(AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY, 'update_existing_only');
  assert.equal(normalizeAutoSyncMode('update_existing_only'), 'update_existing_only');
  assert.equal(normalizeAutoSyncMode('anything_else'), 'fetch_new_and_update_existing');

  const normCfg = normalizeAutoSyncConfig({
    auto_sync_enabled: 'true',
    auto_sync_mode: 'update_existing_only',
    auto_sync_interval_seconds: 180
  });
  assert.equal(normCfg.autoSyncMode, 'update_existing_only');
  assert.equal(normCfg.intervalSeconds, 180);

  assert.equal(toCanonicalSyncLifecycleState({ lastStatus: 'partial' }), 'Partial');
  assert.equal(toCanonicalSyncLifecycleState({ phase: 'pending' }), 'Pending');
  assert.equal(toCanonicalSyncLifecycleState({ phase: 'completed' }), 'Completed');
});

test('4. Mode 1 (update_existing_only) vs Mode 2 in Created ingestion & unchanged existing booking preservation', async () => {
  const db = createAuditMockDb();
  const actor = { id: 'EMP_ADMIN', name: 'المدير العام', role: 'general_manager' };

  // Pre-seed existing reservation 500 with protected internal CRM state
  db.state.reservations.push({
    id: 'RES_500',
    reservation_number: 'RG-500',
    source_reservation_id: '500',
    reference_number: '500',
    customer_name: 'فهد القحطاني',
    customer_phone: '0505000500',
    customer_id_number: '1012345678',
    company_name: 'بدجت',
    branch_name: 'الرياض',
    deliver_branch_name: 'الرياض',
    car_name: 'كامري',
    car_category: 'سيدان',
    start_date: '2026-12-20',
    start_time: '10:00',
    end_date: '2026-12-22',
    end_time: '10:00',
    original_end_date: '2026-12-22',
    original_end_time: '10:00',
    extended_until_date: '',
    extended_until_time: '',
    days_count: 2,
    extended_days_count: 0,
    total_days_count: 2,
    base_amount: 900,
    extensions_count: 0,
    extensions_amount: 0,
    total_amount: 900,
    paid_amount: 900,
    payment_method: '',
    payment_status: 'مدفوع',
    original_status_code: 'confirmed',
    original_status_ar: 'مؤكد',
    internal_status: 'قيد المتابعة',
    is_source_cancelled: false,
    is_source_rejected: false,
    priority: 'عاجل',
    assigned_employee_ids: ['EMP_1'],
    assigned_employee_names: ['موظف المتابعة'],
    pinned_note: 'عميل VIP يجب الحفاظ على الملاحظة',
    has_problem: true,
    no_answer_count: 2,
    row_version: 7,
    deleted_at: null,
    created_workflow_state: '',
    created_at: '2026-12-10T08:00:00.000Z',
    updated_at: '2026-12-10T09:00:00.000Z'
  });

  // Created Mode 1: must NOT insert brand-new Created record 990
  const createdSkipped = await ingestCreatedChunkTx(
    db,
    [
      {
        reservationId: 990,
        reservationNumber: 'RG-990',
        status: 'CREATED',
        clientName: 'جديد مهمل في وضع التحديث فقط',
        clientPhone: '0509900990',
        companyName: 'يلو',
        branchName: 'جدة',
        startDate: '2026-12-25',
        endDate: '2026-12-27'
      }
    ],
    actor,
    new Set(),
    '2026-12-15T10:00:00.000Z',
    { autoSyncMode: 'update_existing_only' }
  );
  assert.equal(createdSkipped.inserted, 0);
  assert.equal(createdSkipped.skippedNew, 1);
  assert.equal(db.state.reservations.some((r) => r.source_reservation_id === '990'), false);

  // Pull direct in Mode 1 against mocked API returning unchanged 500 + new 502
  const prevRgToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'rg_test_token_mode1';
  const mockFetch = (async (url: any) => {
    const u = new URL(String(url));
    const page = Number(u.searchParams.get('page') || '0');
    const mk = (content: any[]) =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ content: page === 0 ? content : [], totalElements: content.length, totalPages: 1, last: true }),
        text: async () => JSON.stringify({ content: page === 0 ? content : [], totalElements: content.length, totalPages: 1, last: true })
      }) as any;
    if (u.pathname.includes('/reservations/filter')) {
      return mk([
        {
          reservationId: 500,
          reservationNumber: 'RG-500',
          clientName: 'فهد القحطاني',
          clientMobile: '0505000500',
          companyArName: 'بدجت',
          receiveBranchArName: 'الرياض',
          deliverBranchArName: 'الرياض',
          carNameAr: 'كامري',
          carCategoryAr: 'سيدان',
          startDate: '2026-12-20T10:00:00',
          endDate: '2026-12-22T10:00:00',
          total: 900,
          paymentStatus: 'مدفوع',
          reservationStatus: 'CONFIRMED'
        },
        {
          reservationId: 502,
          reservationNumber: 'RG-502',
          clientName: 'عميل جديد 502',
          clientMobile: '0505020502',
          companyArName: 'الوفاق',
          receiveBranchArName: 'الرياض',
          deliverBranchArName: 'الرياض',
          carNameAr: 'أكسنت',
          startDate: '2026-12-26T10:00:00',
          endDate: '2026-12-28T10:00:00',
          total: 500,
          reservationStatus: 'CONFIRMED'
        }
      ]);
    }
    return mk([]);
  }) as any;

  try {
    const mode1Res = await pullFromRentalGateDirect(
      db,
      actor,
      { maxPages: 3, autoSyncMode: 'update_existing_only', skipCreatedSync: true },
      mockFetch
    );
    assert.equal(mode1Res.autoSyncMode, 'update_existing_only');
    assert.equal(mode1Res.importedCount, 0);
    assert.equal(mode1Res.skippedNewCount, 1);
    assert.equal(mode1Res.syncComplete, true);
    assert.equal(mode1Res.partial, false);
    assert.equal(db.state.reservations.some((r) => r.source_reservation_id === '502'), false);
    const untouched500 = db.state.reservations.find((r) => r.id === 'RES_500');
    assert.equal(untouched500?.row_version, 7);
    assert.equal(untouched500?.priority, 'عاجل');
    assert.equal(untouched500?.pinned_note, 'عميل VIP يجب الحفاظ على الملاحظة');
    assert.equal(untouched500?.no_answer_count, 2);

    // Partial failure test: if /admin/cancelled-reservations returns HTTP 500, result must be honest partial
    const failFetch = (async (url: any) => {
      const u = new URL(String(url));
      if (u.pathname.includes('/admin/cancelled-reservations')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: 'Upstream 500' }),
          text: async () => '{"message":"Upstream 500"}'
        } as any;
      }
      return mockFetch(url);
    }) as any;

    const partialRes = await pullFromRentalGateDirect(
      db,
      actor,
      { maxPages: 3, autoSyncMode: 'update_existing_only', skipCreatedSync: true },
      failFetch
    );
    assert.equal(partialRes.syncComplete, false);
    assert.equal(partialRes.partial, true);
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.status, 'partial');
    assert.equal(db.state.sync_worker_state[0].last_successful_run_id, 'RUN_PREV_OK');

    // Mode 2 inserts new 502 cleanly
    const mode2Res = await pullFromRentalGateDirect(
      db,
      actor,
      { maxPages: 3, autoSyncMode: 'fetch_new_and_update_existing', skipCreatedSync: true },
      mockFetch
    );
    assert.equal(mode2Res.autoSyncMode, 'fetch_new_and_update_existing');
    assert.equal(mode2Res.importedCount, 1);
    assert.equal(Number(mode2Res.unchangedCount || 0) >= 1, true);
    assert.equal(db.state.reservations.some((r) => r.source_reservation_id === '502'), true);
  } finally {
    if (prevRgToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevRgToken;
  }
});

test('5. Settings persist auto_sync_mode, getSyncStatus reports it, Dashboard Created KPI respects Riyadh date range, and mirrors stay synced', async () => {
  const db = createAuditMockDb();
  const gmSession = {
    tokenHash: 'tok_gm',
    employeeId: 'EMP_ADMIN',
    username: 'admin',
    role: 'general_manager' as const,
    expiresAt: '2099-01-01T00:00:00.000Z',
    user: {
      id: 'EMP_ADMIN',
      name: 'المدير العام',
      username: 'admin',
      role: 'general_manager' as const,
      status: 'active' as const,
      phone: '0500000001',
      email: 'admin@rentcrm.local',
      jobTitle: 'المدير العام',
      lastActivity: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      permissions: [] as string[]
    }
  };

  const upd = await updateSettings(db, gmSession, {
    auto_sync_enabled: true,
    auto_sync_mode: 'update_existing_only',
    auto_sync_interval_seconds: 120,
    auto_sync_interval_value: 2,
    auto_sync_interval_unit: 'minutes',
    auto_sync_interval_hours: 0,
    auto_sync_interval_minutes: 2
  });
  assert.equal(upd.auto_sync_mode, 'update_existing_only');

  const cfg = await getSettings(db, gmSession);
  assert.equal(cfg.auto_sync_mode, 'update_existing_only');

  const syncStat = await getSyncStatus(db, gmSession);
  assert.equal(syncStat.autoSyncMode, 'update_existing_only');
  assert.equal(syncStat.worker.autoSyncMode, 'update_existing_only');

  // Dashboard Created KPI filtered by Riyadh date range
  db.state.reservations.push(
    {
      id: 'CR_DAY1',
      created_workflow_state: 'created',
      created_claimed_by_id: '',
      deleted_at: null,
      created_at: '2026-12-14T20:50:00.000Z' // 2026-12-14 23:50 Riyadh
    },
    {
      id: 'CR_DAY2',
      created_workflow_state: 'created',
      created_claimed_by_id: '',
      deleted_at: null,
      created_at: '2026-12-14T21:10:00.000Z' // 2026-12-15 00:10 Riyadh
    }
  );
  const dashDay2 = await getDashboard(db, gmSession, { range: 'custom', dateFrom: '2026-12-15', dateTo: '2026-12-15' });
  assert.equal(dashDay2.kpis.createdQueueCount, 1);

  // Migration + schema + mirror integrity checks
  assert.ok(EXPECTED_MIGRATION_IDS.includes('2026_12_15_019_autosync_modes_dates_and_indexes'));
  const rootDir = path.resolve(process.cwd());
  assert.equal(
    fs.readFileSync(path.join(rootDir, 'assets/js/app.js'), 'utf8'),
    fs.readFileSync(path.join(rootDir, 'src/assets/js/app.js'), 'utf8')
  );
  assert.equal(
    fs.readFileSync(path.join(rootDir, 'assets/js/core.js'), 'utf8'),
    fs.readFileSync(path.join(rootDir, 'backend/coreBridge.cjs'), 'utf8')
  );
  const schemaSql = fs.readFileSync(path.join(rootDir, 'database/schema.sql'), 'utf8');
  assert.ok(schemaSql.includes('auto_sync_mode'));
  assert.ok(schemaSql.includes('unchanged_count'));
});
