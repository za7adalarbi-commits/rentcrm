import test from 'node:test';
import assert from 'node:assert/strict';
import { crmCore, type AuthSession } from '../backend/auth';
import {
  applyCreatedTransitionTx,
  classifyCreatedApiTransition,
  ingestCreatedChunkTx,
  pullCreatedReservationsAndReconcile
} from '../backend/createdWorkflow';
import type { DbClient, DbExecutor, QueryResult, QueryResultRow } from '../backend/db';
import {
  addFollowUp,
  assignEmployees,
  claimCreatedReservation,
  claimReservation,
  getCreatedPickupFollowUps,
  getCreatedReservations,
  getDashboard,
  getMyFollowUps,
  getReservationDetails,
  getReservations,
  getTodayAndRadar,
  moveFollowUpCard,
  quickUpdateReservationStatus,
  unclaimCreatedReservation,
  unclaimReservation,
  updateCreatedReservationFollowUp
} from '../backend/queries';

function makeSession(user: {
  id: string;
  name: string;
  role: 'agent' | 'supervisor' | 'general_manager' | 'developer';
  username?: string;
}): AuthSession {
  const uname = user.username || user.id.toLowerCase();
  return {
    tokenHash: `tok_${user.id}`,
    employeeId: user.id,
    username: uname,
    role: user.role,
    expiresAt: '2099-01-01T00:00:00.000Z',
    user: {
      id: user.id,
      name: user.name,
      username: uname,
      role: user.role,
      status: 'active',
      permissions: {}
    } as any
  };
}

function createCreatedWorkflowMockDb(): DbExecutor & { state: Record<string, any[]> } {
  const state: Record<string, any[]> = {
    employees: [],
    settings: [{ key: 'allow_agent_view_all', value: 'true' }],
    reservations: [],
    extensions: [],
    assignments: [],
    follow_ups: [],
    follow_up_history: [],
    created_reservation_history: [],
    problems: [],
    problem_updates: [],
    customers: [],
    customer_notes: [],
    customer_note_statuses: [],
    activity_log: [],
    notifications: [],
    change_events: [],
    idempotency_keys: [],
    sheets_mirror_outbox: [],
    error_logs: [],
    system_locks: [],
    reservation_locks: [],
    pinned_critical_reservations: []
  };

  let changeSeq = 0;

  function makeExecutor(targetState: Record<string, any[]>): DbClient {
    async function query<T extends QueryResultRow = any>(sqlText: string, params: any[] = []): Promise<QueryResult<T>> {
      const sql = String(sqlText || '').replace(/\s+/g, ' ').trim();
      const upper = sql.toUpperCase();

      if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/i.test(upper)) {
        return { rows: [] as unknown as T[], rowCount: 0 };
      }

      // 1. Settings
      if (upper.startsWith('SELECT KEY, VALUE FROM SETTINGS')) {
        return { rows: targetState.settings.slice() as unknown as T[], rowCount: targetState.settings.length };
      }

      // 2. Idempotency keys
      if (upper.includes('FROM IDEMPOTENCY_KEYS')) {
        const hit = targetState.idempotency_keys.find(
          (k) => k.idempotency_key === params[0] && k.actor_id === params[1] && k.action_name === params[2]
        );
        return { rows: (hit ? [hit] : []) as unknown as T[], rowCount: hit ? 1 : 0 };
      }
      if (upper.startsWith('INSERT INTO IDEMPOTENCY_KEYS')) {
        targetState.idempotency_keys.push({
          idempotency_key: params[0],
          actor_id: params[1],
          action_name: params[2],
          request_hash: params[3],
          response_json: params[4],
          expires_at: params[5]
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }

      // 3. Change events
      if (upper.startsWith('INSERT INTO CHANGE_EVENTS')) {
        const seq = ++changeSeq;
        targetState.change_events.push({
          seq,
          event_id: params[0],
          entity_type: params[1],
          entity_id: params[2],
          operation_type: params[3],
          changed_fields: JSON.parse(params[4] || '[]'),
          payload_json: JSON.parse(params[5] || '{}'),
          row_version: params[6],
          employee_id: params[7],
          created_at: new Date().toISOString()
        });
        return { rows: [{ seq }] as unknown as T[], rowCount: 1 };
      }

      // 4. Activity log / error log / mirror outbox
      if (upper.startsWith('INSERT INTO ACTIVITY_LOG')) {
        targetState.activity_log.push({
          id: params[0],
          actor_id: params[1],
          actor_name: params[2],
          action: params[3],
          entity_type: params[4],
          entity_id: params[5],
          details: params[6]
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      if (upper.startsWith('INSERT INTO ERROR_LOGS')) {
        targetState.error_logs.push({ message: params[3] || '' });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      if (upper.startsWith('INSERT INTO SHEETS_MIRROR_OUTBOX')) {
        targetState.sheets_mirror_outbox.push({ id: params[0] });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }

      // 5. Created history table
      if (upper.startsWith('INSERT INTO CREATED_RESERVATION_HISTORY')) {
        targetState.created_reservation_history.push({
          id: params[0],
          reservation_id: params[1],
          source_reservation_id: params[2],
          reservation_number: params[3],
          event_type: params[4],
          from_state: params[5],
          to_state: params[6],
          api_status_code: params[7],
          actor_id: params[8],
          actor_name: params[9],
          notes: params[10],
          meta: typeof params[11] === 'string' ? JSON.parse(params[11] || '{}') : (params[11] || {}),
          created_at: params[12] || new Date().toISOString()
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      if (upper.includes('FROM CREATED_RESERVATION_HISTORY')) {
        const rows = targetState.created_reservation_history
          .filter((h) => h.reservation_id === params[0])
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }

      // 6. Customers
      if (upper.startsWith('INSERT INTO CUSTOMERS') || upper.includes('FROM CUSTOMERS')) {
        return { rows: [] as unknown as T[], rowCount: 0 };
      }

      // 7. Assignments
      if (upper.includes('FROM ASSIGNMENTS')) {
        const resId = params[0];
        if (params.length >= 2) {
          const empId = params[1];
          const hit = targetState.assignments.filter(
            (a) => a.reservation_id === resId && a.employee_id === empId && a.status === 'active'
          );
          return { rows: hit as unknown as T[], rowCount: hit.length };
        }
        const hit = targetState.assignments.filter((a) => a.reservation_id === resId && a.status === 'active');
        return { rows: hit as unknown as T[], rowCount: hit.length };
      }
      if (upper.startsWith('INSERT INTO ASSIGNMENTS')) {
        targetState.assignments.push({
          id: params[0],
          reservation_id: params[1],
          reservation_number: params[2],
          employee_id: params[3],
          employee_name: params[4],
          assigned_by_id: params[5] ?? params[3],
          assigned_by_name: params[6] ?? params[4],
          role_type: 'followup',
          status: 'active',
          assigned_at: params[params.length - 1],
          updated_at: params[params.length - 1]
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      if (upper.startsWith('UPDATE ASSIGNMENTS')) {
        const resId = params[0];
        const ts = params[params.length - 1];
        const filterEmps = upper.includes('EMPLOYEE_ID = ANY($2::TEXT[])') && Array.isArray(params[1]) ? params[1] : null;
        targetState.assignments.forEach((a) => {
          if (a.reservation_id === resId && a.status === 'active' && (!filterEmps || filterEmps.includes(a.employee_id))) {
            a.status = 'inactive';
            a.updated_at = ts;
          }
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }

      // 8. Follow-ups & Follow-up history
      if (upper.startsWith('INSERT INTO FOLLOW_UPS')) {
        targetState.follow_ups.push({
          id: params[0],
          reservation_id: params[1],
          reservation_number: params[2],
          customer_name: params[3],
          employee_id: params[4],
          employee_name: params[5],
          status: params[6],
          action: params[7],
          notes: params[8],
          follow_up_date: params[9],
          follow_up_time: params[10],
          created_at: params[11],
          updated_at: params[11]
        });
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      if (upper.includes('FROM FOLLOW_UPS') && !upper.includes('FROM RESERVATIONS')) {
        let rows = targetState.follow_ups.slice();
        if (upper.includes('RESERVATION_ID = ANY($1::TEXT[])')) {
          const ids: string[] = Array.isArray(params[0]) ? params[0] : [];
          rows = rows.filter((f) => ids.includes(f.reservation_id));
        } else if (upper.includes('WHERE RESERVATION_ID = $1')) {
          rows = rows.filter((f) => f.reservation_id === params[0]);
        } else if (upper.includes('WHERE EMPLOYEE_ID = $1')) {
          rows = rows.filter((f) => f.employee_id === params[0]);
        }
        rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        if (upper.includes('COUNT(*)::TEXT')) {
          return { rows: [{ cnt: String(rows.length) }] as unknown as T[], rowCount: 1 };
        }
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }
      if (upper.includes('FROM FOLLOW_UP_HISTORY')) {
        const rows = targetState.follow_up_history.filter((h) => h.reservation_id === params[0]);
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }
      if (upper.includes('FROM PINNED_CRITICAL_RESERVATIONS')) {
        const rows = targetState.pinned_critical_reservations.filter((p) => p.employee_id === params[0]);
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }

      // 9. Aux detail queries
      if (
        upper.includes('FROM EXTENSIONS') ||
        upper.includes('FROM PROBLEMS') ||
        upper.includes('FROM PROBLEM_UPDATES') ||
        upper.includes('FROM CUSTOMER_NOTES') ||
        upper.includes('FROM CUSTOMER_NOTE_STATUSES')
      ) {
        return { rows: [] as unknown as T[], rowCount: 0 };
      }

      // 10. Reservations INSERTS & UPDATES
      if (upper.startsWith('INSERT INTO RESERVATIONS')) {
        const rec = {
          id: params[0],
          source_reservation_id: params[1],
          reservation_number: params[2],
          reference_number: params[3],
          source_created_at: params[4],
          customer_name: params[5],
          customer_phone: params[6],
          customer_email: params[7],
          customer_id_number: params[8],
          company_name: params[9],
          branch_name: params[10],
          deliver_branch_name: params[11],
          car_name: params[12],
          plate_number: params[13],
          car_category: params[14],
          start_date: params[15],
          start_time: params[16],
          original_end_date: params[17],
          original_end_time: params[18],
          end_date: params[17],
          end_time: params[18],
          days_count: params[19],
          total_days_count: params[19],
          original_status_code: params[20],
          original_status_ar: params[21],
          payment_method: params[22],
          payment_status: params[23],
          total_amount: params[24],
          paid_amount: params[25],
          internal_status: params[26],
          priority: 'عادي',
          assigned_employee_ids: [],
          assigned_employee_names: [],
          last_update_text: params[27],
          last_updated_by_id: params[28],
          last_updated_by_name: params[29],
          last_updated_at: params[30],
          status_history: JSON.parse(params[31] || '[]'),
          raw_json: params[32],
          source_updated_at: params[33],
          created_workflow_state: 'created',
          created_claimed_by_id: '',
          created_claimed_by_name: '',
          created_claimed_at: null,
          created_transferred_at: null,
          created_source_status: params[20],
          created_last_checked_at: params[30],
          created_at: params[34],
          updated_at: params[30],
          last_sync_at: params[30],
          deleted_at: null,
          is_source_rejected: false,
          is_source_cancelled: false,
          row_version: 1
        };

        const dupIdx = targetState.reservations.findIndex(
          (r) => r.reservation_number === rec.reservation_number
        );
        if (dupIdx !== -1) {
          const ex = targetState.reservations[dupIdx];
          const curWf = String(ex.created_workflow_state || '');
          targetState.reservations[dupIdx] = {
            ...ex,
            source_reservation_id: rec.source_reservation_id || ex.source_reservation_id,
            customer_name: rec.customer_name || ex.customer_name,
            customer_phone: rec.customer_phone || ex.customer_phone,
            company_name: rec.company_name || ex.company_name,
            branch_name: rec.branch_name || ex.branch_name,
            start_date: rec.start_date || ex.start_date,
            end_date: rec.end_date || ex.end_date,
            original_status_code: rec.original_status_code,
            original_status_ar: rec.original_status_ar,
            created_workflow_state: ['claimed', 'transferred', 'closed'].includes(curWf) ? curWf : 'created',
            created_source_status: rec.original_status_code,
            created_last_checked_at: rec.created_last_checked_at,
            updated_at: rec.updated_at,
            last_sync_at: rec.last_sync_at,
            row_version: Number(ex.row_version || 1) + 1
          };
        } else {
          targetState.reservations.push(rec);
        }
        return { rows: [] as unknown as T[], rowCount: 1 };
      }

      if (upper.startsWith('UPDATE RESERVATIONS SET')) {
        const resId = params[0];
        const idx = targetState.reservations.findIndex((r) => r.id === resId);
        if (idx === -1) return { rows: [] as unknown as T[], rowCount: 0 };
        const ex = targetState.reservations[idx];

        // Claim Created atomic update
        if (upper.includes("SET CREATED_WORKFLOW_STATE = 'CLAIMED'")) {
          const curWf = String(ex.created_workflow_state || '');
          const curClaimer = String(ex.created_claimed_by_id || '');
          if (!['created', 'claimed'].includes(curWf) || (curClaimer && curClaimer !== params[1])) {
            return { rows: [] as unknown as T[], rowCount: 0 };
          }
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            created_workflow_state: 'claimed',
            created_claimed_by_id: params[1],
            created_claimed_by_name: params[2],
            created_claimed_at: params[3],
            assigned_employee_ids: JSON.parse(params[4] || '[]'),
            assigned_employee_names: JSON.parse(params[5] || '[]'),
            last_update_text: params[6],
            last_updated_by_id: params[1],
            last_updated_by_name: params[2],
            last_updated_at: params[3],
            updated_at: params[3],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        // Unclaim Created atomic update
        if (upper.includes("SET CREATED_WORKFLOW_STATE = 'CREATED'")) {
          const curWf = String(ex.created_workflow_state || '');
          if (!['created', 'claimed'].includes(curWf)) {
            return { rows: [] as unknown as T[], rowCount: 0 };
          }
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            created_workflow_state: 'created',
            created_claimed_by_id: '',
            created_claimed_by_name: '',
            created_claimed_at: null,
            assigned_employee_ids: JSON.parse(params[1] || '[]'),
            assigned_employee_names: JSON.parse(params[2] || '[]'),
            last_update_text: params[3],
            last_updated_by_id: params[4],
            last_updated_by_name: params[5],
            last_updated_at: params[6],
            updated_at: params[6],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        // Follow-up note update on Created booking (MUST NOT promote created_workflow_state)
        if (upper.includes('SET LAST_UPDATE_TEXT = $2::TEXT')) {
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            last_update_text: params[1],
            last_updated_by_id: params[2],
            last_updated_by_name: params[3],
            last_updated_at: params[4],
            updated_at: params[4],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        // API-verified transfer
        if (upper.includes("SET CREATED_WORKFLOW_STATE = 'TRANSFERRED'")) {
          const curWf = String(ex.created_workflow_state || '');
          if (!['created', 'claimed'].includes(curWf)) {
            return { rows: [] as unknown as T[], rowCount: 0 };
          }
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            created_workflow_state: 'transferred',
            created_transferred_at: params[1],
            created_source_status: params[2],
            created_last_checked_at: params[1],
            original_status_code: params[2] || ex.original_status_code,
            original_status_ar: params[3] || ex.original_status_ar,
            internal_status: params[3] || ex.internal_status,
            assigned_employee_ids: JSON.parse(params[4] || '[]'),
            assigned_employee_names: JSON.parse(params[5] || '[]'),
            last_update_text: params[6],
            last_updated_by_id: params[7],
            last_updated_by_name: params[8],
            last_updated_at: params[1],
            status_history: JSON.parse(params[9] || '[]'),
            is_source_cancelled: false,
            is_source_rejected: false,
            updated_at: params[1],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        // API-verified closed (rejected / cancelled / failed)
        if (upper.includes("SET CREATED_WORKFLOW_STATE = 'CLOSED'")) {
          const curWf = String(ex.created_workflow_state || '');
          if (!['created', 'claimed'].includes(curWf)) {
            return { rows: [] as unknown as T[], rowCount: 0 };
          }
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            created_workflow_state: 'closed',
            created_source_status: params[1],
            created_last_checked_at: params[2],
            original_status_code: params[1] || ex.original_status_code,
            original_status_ar: params[3] || ex.original_status_ar,
            internal_status: params[3] || ex.internal_status,
            assigned_employee_ids: [],
            assigned_employee_names: [],
            is_source_rejected: Boolean(params[4]) || ex.is_source_rejected,
            is_source_cancelled: Boolean(params[5]) || ex.is_source_cancelled,
            last_update_text: params[6],
            last_updated_by_id: params[7],
            last_updated_by_name: params[8],
            last_updated_at: params[2],
            status_history: JSON.parse(params[9] || '[]'),
            updated_at: params[2],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        // Chunk update existing CREATED
        if (upper.includes('SET SOURCE_RESERVATION_ID = COALESCE')) {
          const nextRv = Number(ex.row_version || 1) + 1;
          targetState.reservations[idx] = {
            ...ex,
            source_reservation_id: params[1] || ex.source_reservation_id,
            customer_name: params[2] || ex.customer_name,
            customer_phone: params[3] || ex.customer_phone,
            customer_email: params[4] || ex.customer_email,
            company_name: params[5] || ex.company_name,
            branch_name: params[6] || ex.branch_name,
            car_name: params[7] || ex.car_name,
            plate_number: params[8] || ex.plate_number,
            start_date: params[9] || ex.start_date,
            start_time: params[10] || ex.start_time,
            end_date: params[11] || ex.end_date,
            end_time: params[12] || ex.end_time,
            total_amount: Number(params[13] || 0) > 0 ? Number(params[13]) : ex.total_amount,
            original_status_code: params[14],
            original_status_ar: params[15],
            created_workflow_state: params[16],
            created_source_status: params[14],
            created_last_checked_at: params[17],
            last_sync_at: params[17],
            raw_json: params[18],
            updated_at: params[17],
            row_version: nextRv
          };
          return { rows: [{ row_version: nextRv }] as unknown as T[], rowCount: 1 };
        }

        if (upper.includes('SET CREATED_LAST_CHECKED_AT = $2::TIMESTAMPTZ')) {
          targetState.reservations[idx] = { ...ex, created_last_checked_at: params[1] };
          return { rows: [] as unknown as T[], rowCount: 1 };
        }

        return { rows: [] as unknown as T[], rowCount: 1 };
      }

      // 11. Reservations SELECTS
      if (upper.includes('FROM RESERVATIONS')) {
        // Specific lookup by id / reservation_number / source_reservation_id
        if (upper.includes('WHERE ID = $1') || upper.includes('WHERE (ID = $1::TEXT')) {
          const targetId = params[0];
          const hit = targetState.reservations.find(
            (r) => !r.deleted_at && (r.id === targetId || r.reservation_number === targetId || r.source_reservation_id === targetId)
          );
          return { rows: (hit ? [hit] : []) as unknown as T[], rowCount: hit ? 1 : 0 };
        }

        // Chunk lookup by ANY($1) OR ANY($2)
        if (upper.includes('WHERE SOURCE_RESERVATION_ID = ANY($1::TEXT[])')) {
          const sList: string[] = Array.isArray(params[0]) ? params[0] : [];
          const nList: string[] = Array.isArray(params[1]) ? params[1] : [];
          const hits = targetState.reservations.filter(
            (r) => sList.includes(String(r.source_reservation_id || '')) || nList.includes(String(r.reservation_number || ''))
          );
          return { rows: hits as unknown as T[], rowCount: hits.length };
        }

        // Pending created reconciliation lookup
        if (upper.includes("COALESCE(CREATED_WORKFLOW_STATE, '') IN ('CREATED', 'CLAIMED')") && !upper.includes('COUNT(') && !upper.includes('DISTINCT') && !upper.includes('LIMIT $')) {
          const hits = targetState.reservations.filter(
            (r) => !r.deleted_at && ['created', 'claimed'].includes(String(r.created_workflow_state || ''))
          );
          return { rows: hits as unknown as T[], rowCount: hits.length };
        }

        // Facets (distinct companies / branches)
        if (upper.includes('SELECT DISTINCT COMPANY_NAME FROM RESERVATIONS')) {
          const pending = targetState.reservations.filter((r) => !r.deleted_at && ['created', 'claimed'].includes(String(r.created_workflow_state || '')));
          const vals = Array.from(new Set(pending.map((r) => r.company_name).filter(Boolean))).sort();
          return { rows: vals.map((company_name) => ({ company_name })) as unknown as T[], rowCount: vals.length };
        }
        if (upper.includes('SELECT DISTINCT BRANCH_NAME FROM RESERVATIONS')) {
          const pending = targetState.reservations.filter((r) => !r.deleted_at && ['created', 'claimed'].includes(String(r.created_workflow_state || '')));
          const vals = Array.from(new Set(pending.map((r) => r.branch_name).filter(Boolean))).sort();
          return { rows: vals.map((branch_name) => ({ branch_name })) as unknown as T[], rowCount: vals.length };
        }

        // Lifecycle & queue aggregate counts
        if (upper.includes('UNCLAIMED_CNT') && upper.includes('MY_CLAIMED_CNT')) {
          const empId = String(params[0] || '');
          const isAgentScope = upper.includes('COALESCE(CREATED_CLAIMED_BY_ID, \'\') = \'\' OR CREATED_CLAIMED_BY_ID = $1');
          const base = targetState.reservations.filter((r) => {
            if (r.deleted_at) return false;
            if (!['created', 'claimed'].includes(String(r.created_workflow_state || ''))) return false;
            if (isAgentScope) {
              return !r.created_claimed_by_id || r.created_claimed_by_id === empId;
            }
            return true;
          });
          return {
            rows: [{
              total_cnt: String(base.length),
              unclaimed_cnt: String(base.filter((r) => !r.created_claimed_by_id && r.created_workflow_state === 'created').length),
              claimed_cnt: String(base.filter((r) => Boolean(r.created_claimed_by_id) || r.created_workflow_state === 'claimed').length),
              my_claimed_cnt: String(base.filter((r) => r.created_claimed_by_id === empId).length),
              team_claimed_cnt: String(base.filter((r) => Boolean(r.created_claimed_by_id)).length)
            }] as unknown as T[],
            rowCount: 1
          };
        }

        if (upper.includes('SELECT COUNT(*)::TEXT AS CREATED_CNT FROM RESERVATIONS')) {
          const cnt = targetState.reservations.filter(
            (r) => !r.deleted_at && ['created', 'claimed'].includes(String(r.created_workflow_state || ''))
          ).length;
          return { rows: [{ created_cnt: String(cnt) }] as unknown as T[], rowCount: 1 };
        }

        if (upper.includes('COUNT(*)::TEXT AS ACTIVE_CNT')) {
          const allNonDeleted = targetState.reservations.filter((r) => !r.deleted_at);
          const nonCreated = allNonDeleted.filter(
            (r) => !['created', 'claimed'].includes(String(r.created_workflow_state || ''))
          );
          const rej = allNonDeleted.filter((r) => r.is_source_rejected).length;
          const can = allNonDeleted.filter((r) => !r.is_source_rejected && r.is_source_cancelled).length;
          const activeNonCreated = nonCreated.filter((r) => !r.is_source_rejected && !r.is_source_cancelled).length;
          return {
            rows: [{
              total_cnt: String(allNonDeleted.length),
              active_cnt: String(activeNonCreated),
              rejected_cnt: String(rej),
              cancelled_cnt: String(can)
            }] as unknown as T[],
            rowCount: 1
          };
        }

        // General filtered list queries on reservations
        let list = targetState.reservations.filter((r) => !r.deleted_at);
        const afterFromParts = sql.split(/\bFROM\s+reservations(?:\s+r)?\b/i);
        const afterFrom = afterFromParts.length > 1 ? afterFromParts.slice(1).join(' ') : sql;
        const whereSeg = (afterFrom.split(/\bWHERE\b/i)[1] || '').split(/\b(?:ORDER BY|GROUP BY|LIMIT)\b/i)[0] || '';

        if (whereSeg.includes("created_workflow_state, '') IN ('created', 'claimed')")) {
          list = list.filter((r) => ['created', 'claimed'].includes(String(r.created_workflow_state || '')));
        } else if (whereSeg.includes("created_workflow_state, '') NOT IN ('created', 'claimed', 'closed')")) {
          list = list.filter((r) => !['created', 'claimed', 'closed'].includes(String(r.created_workflow_state || '')));
        } else if (whereSeg.includes("created_workflow_state, '') NOT IN ('created', 'claimed')")) {
          list = list.filter((r) => !['created', 'claimed'].includes(String(r.created_workflow_state || '')));
        }
        if (whereSeg.includes('is_source_rejected = FALSE') && whereSeg.includes('is_source_cancelled = FALSE')) {
          list = list.filter((r) => !r.is_source_rejected && !r.is_source_cancelled);
        }

        // Claim status / pickup filters
        const orClaimedMatch = whereSeg.match(/\(\s*COALESCE\((?:r\.)?created_claimed_by_id,\s*''\)\s*=\s*''\s*OR\s*(?:r\.)?created_claimed_by_id\s*=\s*\$(\d+)/i);
        if (whereSeg.includes("COALESCE(r.created_claimed_by_id, '') = '' AND COALESCE(r.created_workflow_state, '') = 'created'")) {
          list = list.filter((r) => !r.created_claimed_by_id && r.created_workflow_state === 'created');
        } else if (whereSeg.includes("COALESCE(r.created_claimed_by_id, '') <> '' OR COALESCE(r.created_workflow_state, '') = 'claimed'")) {
          list = list.filter((r) => Boolean(r.created_claimed_by_id) || r.created_workflow_state === 'claimed');
        } else if (orClaimedMatch) {
          const uid = String(params[Number(orClaimedMatch[1]) - 1] || '');
          list = list.filter((r) => !r.created_claimed_by_id || r.created_claimed_by_id === uid);
        } else if (whereSeg.includes('created_claimed_by_id = $')) {
          const m = whereSeg.match(/created_claimed_by_id = \$(\d+)/);
          if (m) {
            const uid = String(params[Number(m[1]) - 1] || '');
            list = list.filter((r) => r.created_claimed_by_id === uid);
          }
        }

        // Assigned filter for getMyFollowUps
        if (whereSeg.includes('assigned_employee_ids @>')) {
          const m = whereSeg.match(/assigned_employee_ids @> \$(\d+)/);
          if (m) {
            const arr = JSON.parse(String(params[Number(m[1]) - 1] || '[]'));
            list = list.filter((r) =>
              arr.every((eid: string) => (r.assigned_employee_ids || []).includes(eid))
            );
          }
        }

        // Search filter (if ILIKE present)
        const ilikeMatch = whereSeg.match(/ILIKE \$(\d+)/);
        if (ilikeMatch) {
          const q = String(params[Number(ilikeMatch[1]) - 1] || '').replace(/%/g, '').toLowerCase();
          if (q) {
            list = list.filter((r) =>
              [
                r.reservation_number,
                r.source_reservation_id,
                r.customer_name,
                r.customer_phone,
                r.company_name,
                r.branch_name,
                r.created_claimed_by_name
              ].some((f) => String(f || '').toLowerCase().includes(q))
            );
          }
        }

        if (upper.includes('AS CNT')) {
          return { rows: [{ cnt: upper.includes('::INT') ? list.length : String(list.length) }] as unknown as T[], rowCount: 1 };
        }
        if (upper.includes('AS TOTAL_CNT')) {
          return { rows: [{ total_cnt: String(list.length) }] as unknown as T[], rowCount: 1 };
        }

        // Enrich followups_count if requested
        const enriched = list.map((r) => ({
          ...r,
          is_followed: targetState.follow_ups.some((f) => f.reservation_id === r.id),
          followups_count: targetState.follow_ups.filter((f) => f.reservation_id === r.id).length
        }));
        return { rows: enriched as unknown as T[], rowCount: enriched.length };
      }

      return { rows: [] as T[], rowCount: 0 };
    }

    return { query };
  }

  const rootClient = makeExecutor(state);

  return {
    state,
    query: rootClient.query,
    async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
      const snapshot = JSON.stringify(state);
      const txClient = makeExecutor(state);
      try {
        return await fn(txClient);
      } catch (err) {
        const restored = JSON.parse(snapshot);
        for (const k of Object.keys(state)) {
          state[k] = restored[k] || [];
        }
        throw err;
      }
    }
  };
}

function jsonResp(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function makeRawCreated(num: string, overrides: Record<string, any> = {}) {
  return {
    id: num,
    reservationNumber: num,
    status: 'CREATED',
    reservationStatus: 'CREATED',
    clientName: `عميل ${num}`,
    clientMobile: `05500${num.slice(-5)}`,
    companyArName: 'شركة النخبة',
    branchName: 'الرياض',
    carNameAr: 'تويوتا كامري',
    startDate: '2026-12-20T10:00:00Z',
    endDate: '2026-12-23T10:00:00Z',
    totalAmount: 950,
    ...overrides
  };
}

test('1. Pulling CREATED reservations from mocked endpoint stores only CREATED and skips non-CREATED', async () => {
  const db = createCreatedWorkflowMockDb();
  const actor = { id: 'EMP_SUP', name: 'سعد المشرف' };

  const fetchMock: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) {
      return jsonResp({
        content: [
          makeRawCreated('8801'),
          makeRawCreated('8802'),
          makeRawCreated('8803', { status: 'CONFIRMED', reservationStatus: 'CONFIRMED' })
        ],
        last: true,
        totalElements: 3
      });
    }
    return jsonResp({ error: 'unexpected url' }, 404);
  };

  const res = await pullCreatedReservationsAndReconcile(db, actor, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetchMock,
    retryBaseDelayMs: 0
  });

  assert.equal(res.insertedCount, 2);
  assert.equal(res.skippedNonCreated, 1);
  assert.equal(db.state.reservations.length, 2);
  assert.ok(db.state.reservations.every((r) => r.created_workflow_state === 'created'));
  assert.equal(db.state.created_reservation_history.filter((h) => h.event_type === 'pulled_created').length, 2);
});

test('2. Streamed pagination commits page-by-page without full buffering and deduplicates overlaps', async () => {
  const db = createCreatedWorkflowMockDb();
  const actor = { id: 'EMP_SUP', name: 'سعد المشرف' };
  let pageRequests = 0;

  const fetchMock: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) {
      pageRequests++;
      if (!url.includes('cursor=c2') && !url.includes('page=1')) {
        return jsonResp({
          content: [makeRawCreated('8901'), makeRawCreated('8902')],
          nextCursor: 'c2',
          last: false
        });
      }
      return jsonResp({
        content: [makeRawCreated('8902'), makeRawCreated('8903')], // 8902 overlaps
        last: true
      });
    }
    return jsonResp({}, 404);
  };

  const res = await pullCreatedReservationsAndReconcile(db, actor, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetchMock,
    pageSize: 10,
    retryBaseDelayMs: 0
  });

  assert.equal(pageRequests, 2);
  assert.equal(res.pagesFetched, 2);
  assert.equal(res.fetchedCount, 4);
  assert.equal(res.insertedCount, 3);
  assert.equal(db.state.reservations.length, 3);
});

test('3. CREATED bookings appear in getCreatedReservations and are completely isolated from getReservations, getMyFollowUps, and getTodayAndRadar', async () => {
  const db = createCreatedWorkflowMockDb();
  const supSession = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });

  await ingestCreatedChunkTx(
    db,
    [makeRawCreated('9001')],
    supSession.user,
    new Set(),
    '2026-12-14T10:00:00.000Z'
  );
  // Also insert an ordinary active booking
  db.state.reservations.push({
    id: 'RES_ACT_1',
    source_reservation_id: '7001',
    reservation_number: '7001',
    customer_name: 'عميل نشط',
    customer_phone: '0501112222',
    company_name: 'الوفاق',
    branch_name: 'جدة',
    car_name: 'هيونداي سوناتا',
    start_date: '2026-12-14',
    end_date: '2026-12-16',
    original_status_code: 'CONFIRMED',
    original_status_ar: 'مؤكد',
    internal_status: 'تم الحجز',
    assigned_employee_ids: ['EMP_SUP'],
    assigned_employee_names: ['المشرف'],
    created_workflow_state: '',
    deleted_at: null,
    is_source_rejected: false,
    is_source_cancelled: false,
    created_at: '2026-12-14T09:00:00.000Z',
    updated_at: '2026-12-14T09:00:00.000Z'
  });

  const createdList = await getCreatedReservations(db, supSession, {});
  assert.equal(createdList.items.length, 1);
  assert.equal(createdList.items[0].reservationNumber, '9001');

  const activeRes = await getReservations(db, supSession, { lifecycle: 'active' });
  assert.equal(activeRes.items.length, 1);
  assert.equal(activeRes.items[0].reservationNumber, '7001');
  assert.equal(activeRes.lifecycleCounts.created, 1);

  const allRes = await getReservations(db, supSession, { lifecycle: 'all' });
  assert.equal(allRes.items.length, 2);
  assert.equal(allRes.lifecycleCounts.all, 2);
  assert.deepEqual(
    allRes.items.map((r: any) => r.reservationNumber).sort(),
    ['7001', '9001']
  );

  const myFu = await getMyFollowUps(db, supSession, {});
  assert.equal(myFu.assignedReservations.length, 1);
  assert.equal(myFu.assignedReservations[0].reservationNumber, '7001');
  assert.equal(myFu.createdQueueCount, 1);

  const todayRadar = await getTodayAndRadar(db, supSession, { todayDate: '2026-12-14' });
  const radarPool = [
    ...(todayRadar.items || []),
    ...(todayRadar.todaySummary?.items || []),
    ...(todayRadar.radarSummary?.items || [])
  ];
  assert.ok(radarPool.every((r: any) => r.reservationNumber !== '9001'));
});

test('4. Agent pickup queue isolation: agents see only unclaimed + own claimed, supervisors see team', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف 1', role: 'agent' });
  const ag2 = makeSession({ id: 'EMP_A2', name: 'موظف 2', role: 'agent' });
  const sup = makeSession({ id: 'EMP_SUP', name: 'مشرف', role: 'supervisor' });

  await ingestCreatedChunkTx(
    db,
    [makeRawCreated('9101'), makeRawCreated('9102')],
    sup.user,
    new Set(),
    '2026-12-14T10:00:00.000Z'
  );

  // Agent 1 claims 9101
  const r9101 = db.state.reservations.find((r) => r.reservation_number === '9101');
  await claimCreatedReservation(db, ag1, { reservationId: r9101.id });

  const qAg1 = await getCreatedPickupFollowUps(db, ag1, {});
  assert.equal(qAg1.items.length, 2); // own claimed 9101 + unclaimed 9102
  assert.equal(qAg1.isPrivilegedViewer, false);

  const qAg2 = await getCreatedPickupFollowUps(db, ag2, {});
  assert.equal(qAg2.items.length, 1); // only unclaimed 9102; 9101 hidden from ag2
  assert.equal(qAg2.items[0].reservationNumber, '9102');

  const qSup = await getCreatedPickupFollowUps(db, sup, {});
  assert.equal(qSup.items.length, 2);
  assert.equal(qSup.isPrivilegedViewer, true);
});

test('5. Claiming CREATED booking assigns claimer metadata & stays inside Created queue without premature promotion', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'أحمد العتيبي', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9201')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];

  const claimedRes = await claimCreatedReservation(db, ag1, { reservationId: target.id });
  assert.equal(claimedRes.claimed, true);
  assert.equal(claimedRes.reservation.createdWorkflowState, 'claimed');
  assert.equal(claimedRes.reservation.createdClaimedById, 'EMP_A1');
  assert.equal(claimedRes.reservation.createdClaimedByName, 'أحمد العتيبي');
  assert.ok(claimedRes.reservation.createdClaimedAt);

  // Still in Created queue, NOT in main getMyFollowUps.assignedReservations
  const myFu = await getMyFollowUps(db, ag1, {});
  assert.equal(myFu.assignedReservations.length, 0);
  const createdTab = await getCreatedReservations(db, ag1, {});
  assert.equal(createdTab.items.length, 1);
  assert.equal(createdTab.items[0].createdWorkflowState, 'claimed');
});

test('6. Concurrent double-claim on same CREATED booking blocks second employee with CONFLICT_ALREADY_CLAIMED', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف أول', role: 'agent' });
  const ag2 = makeSession({ id: 'EMP_A2', name: 'موظف ثاني', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9301')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];

  await claimCreatedReservation(db, ag1, { reservationId: target.id });

  await assert.rejects(
    () => claimCreatedReservation(db, ag2, { reservationId: target.id }),
    /CONFLICT_ALREADY_CLAIMED/
  );
  assert.equal(db.state.reservations[0].created_claimed_by_id, 'EMP_A1');
});

test('7. Recording follow-up notes on claimed CREATED booking persists notes & history without promoting out of Created', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'سارة محمد', role: 'agent' });
  const ag2 = makeSession({ id: 'EMP_A2', name: 'موظف آخر', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9401')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];
  await claimCreatedReservation(db, ag1, { reservationId: target.id });

  const upd = await updateCreatedReservationFollowUp(db, ag1, {
    reservationId: target.id,
    action: 'تواصل هاتفي',
    notes: 'العميل يجهز الدفع البنكي خلال ساعة'
  });

  assert.equal(upd.followUp.notes, 'العميل يجهز الدفع البنكي خلال ساعة');
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');
  assert.ok(db.state.created_reservation_history.some((h) => h.event_type === 'followup_logged'));

  // Other agent cannot mutate ag1's claimed CREATED booking
  await assert.rejects(
    () =>
      updateCreatedReservationFollowUp(db, ag2, {
        reservationId: target.id,
        notes: 'محاولة غير مصرح بها'
      }),
    /FORBIDDEN/
  );
});

test('8. API-verified confirmation transfers claimed CREATED booking to main My Follow-Ups on same row & removes from Created tabs', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'نواف الحربي', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9501')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];
  await claimCreatedReservation(db, ag1, { reservationId: target.id });

  // Mock RG API returning empty ?status=CREATED (no longer CREATED) + CONFIRMED on detail endpoint
  const fetchMock: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) {
      return jsonResp({ content: [], last: true, totalElements: 0 });
    }
    if (url.includes('/reservations/9501')) {
      return jsonResp({ id: '9501', reservationNumber: '9501', status: 'CONFIRMED', reservationStatus: 'CONFIRMED' });
    }
    return jsonResp({}, 404);
  };

  const syncRes = await pullCreatedReservationsAndReconcile(db, ag1.user, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetchMock,
    retryBaseDelayMs: 0
  });

  assert.equal(syncRes.transferredCount, 1);
  assert.equal(db.state.reservations[0].id, target.id);
  assert.equal(db.state.reservations[0].created_workflow_state, 'transferred');
  assert.ok(db.state.reservations[0].created_transferred_at);

  const createdTab = await getCreatedReservations(db, ag1, {});
  assert.equal(createdTab.items.length, 0);
  const pickupTab = await getCreatedPickupFollowUps(db, ag1, {});
  assert.equal(pickupTab.items.length, 0);

  const myFu = await getMyFollowUps(db, ag1, {});
  assert.equal(myFu.assignedReservations.length, 1);
  assert.equal(myFu.assignedReservations[0].id, target.id);

  const mainRes = await getReservations(db, ag1, { lifecycle: 'all' });
  assert.equal(mainRes.items.length, 1);
  assert.equal(mainRes.items[0].id, target.id);
});

test('9. HTTP 5xx, 401, and network errors NEVER prematurely promote CREATED bookings', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف 1', role: 'agent' });

  // Pure classifier checks
  assert.equal(classifyCreatedApiTransition({ status: 'CONFIRMED' }, 'claimed', false).action, 'noop');
  assert.equal(classifyCreatedApiTransition(null, 'claimed', true).action, 'noop');
  assert.equal(classifyCreatedApiTransition({ status: 'CREATED' }, 'claimed', true).action, 'noop');

  await ingestCreatedChunkTx(db, [makeRawCreated('9601')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];
  await claimCreatedReservation(db, ag1, { reservationId: target.id });

  // Server 500 on detail lookup
  const fetch500: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) return jsonResp({ content: [], last: true });
    return jsonResp({ message: 'Server Error' }, 500);
  };
  const r500 = await pullCreatedReservationsAndReconcile(db, ag1.user, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetch500,
    retryBaseDelayMs: 0,
    maxRetries: 1
  });
  assert.equal(r500.transferredCount, 0);
  assert.equal(r500.failedChecks, 1);
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');

  // 401 rejects cleanly without touching DB state
  const fetch401: typeof fetch = async () => jsonResp({ status: 401, detail: 'Token expired' }, 401);
  await assert.rejects(() =>
    pullCreatedReservationsAndReconcile(db, ag1.user, {
      baseApi: 'https://api.rentalgate.net/api',
      authHeaders: { Authorization: 'Bearer expired' },
      fetchFn: fetch401,
      retryBaseDelayMs: 0,
      maxRetries: 1
    })
  );
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');
});

test('10. Rejected, cancelled, or expired API statuses close CREATED record without promoting to active My Follow-Ups', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف 1', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9701'), makeRawCreated('9702')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const r1 = db.state.reservations.find((r) => r.reservation_number === '9701');
  await claimCreatedReservation(db, ag1, { reservationId: r1.id });

  const fetchMock: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) return jsonResp({ content: [], last: true });
    if (url.includes('/reservations/9701')) return jsonResp({ id: '9701', status: 'CANCELLED' });
    if (url.includes('/reservations/9702')) return jsonResp({ id: '9702', status: 'REJECTED' });
    return jsonResp({}, 404);
  };

  const res = await pullCreatedReservationsAndReconcile(db, ag1.user, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetchMock,
    retryBaseDelayMs: 0
  });

  assert.equal(res.closedCount, 2);
  assert.equal(res.transferredCount, 0);
  assert.ok(db.state.reservations.every((r) => r.created_workflow_state === 'closed'));

  const createdTab = await getCreatedReservations(db, ag1, {});
  assert.equal(createdTab.items.length, 0);
  const myFu = await getMyFollowUps(db, ag1, {});
  assert.equal(myFu.assignedReservations.length, 0);
});

test('11. Outage recovery: pending claimed booking recovers & transfers cleanly once API comes back online', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف التعافي', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9801')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  await claimCreatedReservation(db, ag1, { reservationId: db.state.reservations[0].id });

  // Simulate outage (network throw on detail check)
  const outageFetch: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) return jsonResp({ content: [], last: true });
    throw new Error('ECONNRESET');
  };
  const rOutage = await pullCreatedReservationsAndReconcile(db, ag1.user, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: outageFetch,
    retryBaseDelayMs: 0,
    maxRetries: 1
  });
  assert.equal(rOutage.failedChecks, 1);
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');

  // Recovery run
  const recoverFetch: typeof fetch = async (input: any) => {
    const url = String(input);
    if (url.includes('status=CREATED')) return jsonResp({ content: [], last: true });
    if (url.includes('/reservations/9801')) return jsonResp({ id: '9801', status: 'BOOKED' });
    return jsonResp({}, 404);
  };
  const rRecover = await pullCreatedReservationsAndReconcile(db, ag1.user, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: recoverFetch,
    retryBaseDelayMs: 0
  });
  assert.equal(rRecover.transferredCount, 1);
  assert.equal(db.state.reservations[0].created_workflow_state, 'transferred');
});

test('12. getReservationDetails returns full createdHistory timeline across claim, notes, and API transfer', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'خالد الموظف', role: 'agent' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9901')], ag1.user, new Set(), '2026-12-14T10:00:00.000Z');
  const resId = db.state.reservations[0].id;
  await claimCreatedReservation(db, ag1, { reservationId: resId });
  await updateCreatedReservationFollowUp(db, ag1, {
    reservationId: resId,
    action: 'تواصل',
    notes: 'تم شرح الشروط'
  });

  await db.withTransaction(async (tx) => {
    const decision = classifyCreatedApiTransition({ status: 'APPROVED' }, 'claimed', true);
    await applyCreatedTransitionTx(tx, {
      reservationId: resId,
      decision,
      apiRaw: { status: 'APPROVED' },
      actor: { id: 'SYSTEM', name: 'Auto Sync' }
    });
  });

  const det = await getReservationDetails(db, ag1, { reservationId: resId });
  assert.ok(Array.isArray(det.createdHistory));
  assert.equal(det.createdHistory.length, 4);
  const events = det.createdHistory.map((h: any) => h.eventType);
  assert.ok(events.includes('pulled_created'));
  assert.ok(events.includes('claimed'));
  assert.ok(events.includes('followup_logged'));
  assert.ok(events.includes('transferred_to_followups'));
});

test('13. Legacy rows without created_workflow_state (even internalStatus=تم الإنشاء) remain in main Reservations & never leak into Created tabs', async () => {
  const db = createCreatedWorkflowMockDb();
  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });

  db.state.reservations.push({
    id: 'RES_LEGACY_1',
    source_reservation_id: '7777',
    reservation_number: '7777',
    customer_name: 'حجز قديم',
    customer_phone: '0507777777',
    company_name: 'المفتاح',
    branch_name: 'الدمام',
    car_name: 'كيا K5',
    start_date: '2026-12-10',
    end_date: '2026-12-12',
    original_status_code: 'CREATED',
    original_status_ar: 'تم الإنشاء',
    internal_status: 'تم الإنشاء',
    assigned_employee_ids: [],
    assigned_employee_names: [],
    created_workflow_state: '',
    deleted_at: null,
    is_source_rejected: false,
    is_source_cancelled: false,
    created_at: '2026-12-10T09:00:00.000Z',
    updated_at: '2026-12-10T09:00:00.000Z'
  });

  const createdList = await getCreatedReservations(db, sup, {});
  assert.equal(createdList.items.length, 0);

  const pickupList = await getCreatedPickupFollowUps(db, sup, {});
  assert.equal(pickupList.items.length, 0);

  const mainList = await getReservations(db, sup, { lifecycle: 'all' });
  assert.equal(mainList.items.length, 1);
  assert.equal(mainList.items[0].reservationNumber, '7777');
});

test('14. Shared RGCrmCore client helpers isolate pending CREATED items from main table & support Created filters', () => {
  const pendingCreated = {
    id: 'RES_C1',
    reservationNumber: 'C100',
    customerName: 'سالم',
    customerPhone: '0551234567',
    companyName: 'بدجت',
    branchName: 'الرياض',
    carName: 'إلنترا',
    startDate: '2026-12-20',
    createdWorkflowState: 'created',
    createdClaimedById: '',
    originalStatusCode: 'CREATED',
    internalStatus: 'تم الإنشاء'
  };
  const pendingClaimed = {
    ...pendingCreated,
    id: 'RES_C2',
    reservationNumber: 'C101',
    createdWorkflowState: 'claimed',
    createdClaimedById: 'EMP_A1',
    createdClaimedByName: 'موظف 1'
  };
  const activeStd = {
    ...pendingCreated,
    id: 'RES_A1',
    reservationNumber: 'A200',
    createdWorkflowState: '',
    originalStatusCode: 'CONFIRMED',
    internalStatus: 'تم الحجز'
  };
  const transferred = {
    ...pendingCreated,
    id: 'RES_T1',
    reservationNumber: 'T300',
    createdWorkflowState: 'transferred',
    originalStatusCode: 'CONFIRMED',
    internalStatus: 'تم الحجز'
  };

  assert.equal(crmCore.isCreatedWorkflowPending(pendingCreated), true);
  assert.equal(crmCore.isCreatedWorkflowPending(pendingClaimed), true);
  assert.equal(crmCore.isCreatedWorkflowPending(activeStd), false);
  assert.equal(crmCore.isCreatedWorkflowPending(transferred), false);

  const activeFiltered = crmCore.filterReservations(
    [pendingCreated, pendingClaimed, activeStd, transferred],
    [],
    { lifecycle: 'active' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(
    activeFiltered.map((r: any) => r.id).sort(),
    ['RES_A1', 'RES_T1']
  );

  const allInclusive = crmCore.filterReservations(
    [pendingCreated, pendingClaimed, activeStd, transferred],
    [],
    { lifecycle: 'all' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(
    allInclusive.map((r: any) => r.id).sort(),
    ['RES_A1', 'RES_C1', 'RES_C2', 'RES_T1']
  );

  const excludedCreated = crmCore.filterReservations(
    [pendingCreated, pendingClaimed, activeStd, transferred],
    [],
    { lifecycle: 'all', excludeCreatedPending: true },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(
    excludedCreated.map((r: any) => r.id).sort(),
    ['RES_A1', 'RES_T1']
  );

  const createdMine = crmCore.filterCreatedReservations(
    [pendingCreated, pendingClaimed, activeStd, transferred],
    { claimStatus: 'mine' },
    { role: 'agent', employeeId: 'EMP_A1' }
  );
  assert.deepEqual(
    createdMine.map((r: any) => r.id),
    ['RES_C2']
  );

  const createdUnclaimed = crmCore.filterCreatedReservations(
    [pendingCreated, pendingClaimed],
    { claimStatus: 'unclaimed' },
    { role: 'agent', employeeId: 'EMP_A1' }
  );
  assert.deepEqual(
    createdUnclaimed.map((r: any) => r.id),
    ['RES_C1']
  );
});

test('15. 1-indexed API responses advance from page=0 to page=2 without looping on page=1', async () => {
  const db = createCreatedWorkflowMockDb();
  const actor = { id: 'EMP_SUP', name: 'سعد المشرف' };
  const requestedUrls: string[] = [];

  const fetchMock: typeof fetch = async (input: any) => {
    const url = String(input);
    requestedUrls.push(url);
    const parsedUrl = new URL(url);
    const pg = Number(parsedUrl.searchParams.get('page') || '0');
    if (pg === 0) {
      return jsonResp({
        content: [makeRawCreated('8701'), makeRawCreated('8702')],
        currentPage: 1,
        totalPages: 2
      });
    }
    if (pg === 2) {
      return jsonResp({
        content: [makeRawCreated('8703')],
        currentPage: 2,
        totalPages: 2
      });
    }
    return jsonResp({ error: `unexpected page ${pg}` }, 500);
  };

  const res = await pullCreatedReservationsAndReconcile(db, actor, {
    baseApi: 'https://api.rentalgate.net/api',
    authHeaders: { Authorization: 'Bearer fake' },
    fetchFn: fetchMock,
    pageSize: 10,
    retryBaseDelayMs: 0
  });

  assert.equal(requestedUrls.length, 2);
  assert.equal(new URL(requestedUrls[0]).searchParams.get('page'), '0');
  assert.equal(new URL(requestedUrls[1]).searchParams.get('page'), '2');
  assert.equal(res.pagesFetched, 2);
  assert.equal(res.insertedCount, 3);
  assert.equal(db.state.reservations.length, 3);
});

test('16. queries.ts delegates claim/unclaim & blocks status updates, kanban move, and manual assign on pending CREATED bookings', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف 1', role: 'agent' });
  const ag2 = makeSession({ id: 'EMP_A2', name: 'موظف 2', role: 'agent' });
  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9851')], sup.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];

  // claimReservation routes cleanly to claimCreatedReservation
  const claim1 = await claimReservation(db, ag1, { reservationId: target.id });
  assert.equal((claim1 as any).claimed, true);
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');
  assert.equal(db.state.reservations[0].created_claimed_by_id, 'EMP_A1');

  await assert.rejects(
    () => claimReservation(db, ag2, { reservationId: target.id }),
    /CONFLICT_ALREADY_CLAIMED/
  );

  // Manual status/kanban/assign mutations must remain blocked on pending CREATED rows
  await assert.rejects(
    () => quickUpdateReservationStatus(db, sup, { reservationId: target.id, status: 'تم الحجز' }),
    /FORBIDDEN_MANUAL_ACTION/
  );
  await assert.rejects(
    () => moveFollowUpCard(db, sup, { reservationId: target.id, targetStatus: 'تم الحجز' }),
    /FORBIDDEN_MANUAL_ACTION/
  );
  await assert.rejects(
    () => assignEmployees(db, sup, { reservationId: target.id, employeeIds: ['EMP_A2'] }),
    /FORBIDDEN_MANUAL_ACTION/
  );

  // addFollowUp preserves internalStatus & created_workflow_state while enforcing claimer ownership
  await assert.rejects(
    () =>
      addFollowUp(db, ag2, {
        reservationId: target.id,
        status: 'تم الحجز',
        action: 'تواصل',
        notes: 'غير مصرح'
      }),
    /FORBIDDEN/
  );

  const fuRes = await addFollowUp(db, ag1, {
    reservationId: target.id,
    status: 'تم الحجز',
    action: 'تواصل مع العميل',
    notes: 'بانتظار السداد من العميل'
  });
  assert.equal(fuRes.reservation.internalStatus, 'تم الإنشاء');
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');
  assert.ok(db.state.created_reservation_history.some((h) => h.event_type === 'followup_logged'));
});

test('17. Dashboard metrics & queries exclude pending CREATED bookings', async () => {
  const pendingCreated = {
    id: 'RES_D1',
    reservationNumber: 'D100',
    customerName: 'عميل تم الإنشاء',
    companyName: 'بدجت',
    internalStatus: 'تم الإنشاء',
    originalStatusCode: 'CREATED',
    createdWorkflowState: 'created',
    totalAmount: 500,
    startDate: '2026-12-14'
  };
  const activeBooking = {
    id: 'RES_D2',
    reservationNumber: 'D200',
    customerName: 'عميل نشط',
    companyName: 'الوفاق',
    internalStatus: 'تم الحجز',
    originalStatusCode: 'CONFIRMED',
    createdWorkflowState: '',
    totalAmount: 1200,
    startDate: '2026-12-14'
  };

  const metrics = crmCore.computeDashboardMetrics(
    [pendingCreated, activeBooking],
    [],
    [],
    [],
    { start: '', end: '' },
    '2026-12-14',
    {}
  );
  assert.equal(metrics.kpis.totalReservations, 1);
  assert.equal(metrics.kpis.created, 0);
  assert.equal(metrics.kpis.booked, 1);

  // Verify backend getDashboard SQL includes created_workflow_state exclusion filter
  const capturedSqls: string[] = [];
  const spyExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      capturedSqls.push(String(sql).replace(/\s+/g, ' ').trim());
      return { rows: [{ total_cnt: 1, active_cnt: 1, today_cnt: 1, cancelled_cnt: 0, rejected_cnt: 0 }] as unknown as T[], rowCount: 1 };
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (s, p) => spyExec.query(s, p) });
    }
  };
  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });
  await getDashboard(spyExec, sup, { forceRefresh: true, todayDate: '2026-12-14' });
  const resAggSql = capturedSqls.find((s) => s.includes('FROM reservations') && s.includes('COUNT(*)'));
  assert.ok(resAggSql, 'Dashboard reservation aggregation query must run');
  assert.ok(
    resAggSql.includes("created_workflow_state, '') NOT IN ('created', 'claimed')"),
    'Dashboard query must exclude pending CREATED bookings'
  );
});

test('18. Sub-section RBAC restricts getCreatedReservations and getCreatedPickupFollowUps when hidden', async () => {
  const db = createCreatedWorkflowMockDb();
  const restrictedAgent: AuthSession = {
    ...makeSession({ id: 'EMP_RST', name: 'موظف مقيد', role: 'agent' }),
    user: {
      id: 'EMP_RST',
      name: 'موظف مقيد',
      username: 'restricted_ag',
      role: 'agent',
      status: 'active',
      permissions: ['view_reservations', 'view_my_followups', 'perms_subsections_configured', 'sub_view_res_all']
    } as any
  };

  await assert.rejects(
    () => getCreatedReservations(db, restrictedAgent, {}),
    /FORBIDDEN/
  );
  await assert.rejects(
    () => getCreatedPickupFollowUps(db, restrictedAgent, {}),
    /FORBIDDEN/
  );
});

test('19. unclaimCreatedReservation & unclaimReservation delegation reset claim cleanly, enforce ownership, log audit history, and allow re-claim', async () => {
  const db = createCreatedWorkflowMockDb();
  const ag1 = makeSession({ id: 'EMP_A1', name: 'موظف 1', role: 'agent' });
  const ag2 = makeSession({ id: 'EMP_A2', name: 'موظف 2', role: 'agent' });
  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });

  await ingestCreatedChunkTx(db, [makeRawCreated('9860')], sup.user, new Set(), '2026-12-14T10:00:00.000Z');
  const target = db.state.reservations[0];

  await claimCreatedReservation(db, ag1, { reservationId: target.id });
  assert.equal(db.state.reservations[0].created_workflow_state, 'claimed');
  assert.equal(db.state.reservations[0].created_claimed_by_id, 'EMP_A1');

  // Another non-privileged agent cannot unclaim EMP_A1's booking
  await assert.rejects(
    () => unclaimCreatedReservation(db, ag2, { reservationId: target.id }),
    /FORBIDDEN/
  );

  // Claimer can unclaim via unclaimReservation (delegates to unclaimCreatedReservation)
  const unc1 = await unclaimReservation(db, ag1, { reservationId: target.id });
  assert.equal((unc1 as any).unclaimed, true);
  assert.equal(db.state.reservations[0].created_workflow_state, 'created');
  assert.equal(db.state.reservations[0].created_claimed_by_id, '');
  assert.deepEqual(db.state.reservations[0].assigned_employee_ids, []);
  assert.ok(db.state.assignments.every((a) => a.status === 'inactive'));
  assert.ok(db.state.created_reservation_history.some((h) => h.event_type === 'unclaimed' && h.to_state === 'created'));

  // Booking remains isolated in CREATED queue and can now be claimed by EMP_A2
  const claim2 = await claimCreatedReservation(db, ag2, { reservationId: target.id });
  assert.equal((claim2 as any).claimed, true);
  assert.equal(db.state.reservations[0].created_claimed_by_id, 'EMP_A2');

  // Supervisor can unclaim EMP_A2's booking
  const uncSup = await unclaimCreatedReservation(db, sup, { reservationId: target.id });
  assert.equal((uncSup as any).unclaimed, true);
  assert.equal(db.state.reservations[0].created_workflow_state, 'created');
  assert.equal(db.state.reservations[0].created_claimed_by_id, '');
});


