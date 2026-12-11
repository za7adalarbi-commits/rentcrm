import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthSession } from '../backend/auth';
import type { DbClient, DbExecutor, QueryResult } from '../backend/db';
import { OptimisticConflictError, disableEmployee, reportClientError } from '../backend/queries';
import { getDeveloperControlCenter } from '../backend/devControlCenter';
import { getActiveSyncRunState, pullFromRentalGateDirect } from '../backend/syncService';
import {
  SYNC_STAGES,
  computePullButtonMode,
  computeSyncStagesProgress,
  createInitialSyncSnapshot,
  evaluateEmployeeSwitchPolicy,
  formatElapsedSeconds,
  getSyncStageSubtitle,
  mapBackendPhaseToSyncState,
  normalizeDevControlPoolMetrics,
  reduceSendButtonState
} from '../src/utils/syncState';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function createUpgradeMockExecutor(): DbExecutor & { state: Record<string, any[]> } {
  const state: Record<string, any[]> = {
    employees: [],
    users: [],
    sessions: [],
    settings: [],
    reservations: [],
    extensions: [],
    assignments: [],
    follow_ups: [],
    follow_up_history: [],
    problems: [],
    activity_log: [],
    notifications: [],
    sheets_mirror_outbox: [],
    sync_log: [],
    sync_checkpoints: [],
    sync_locks: [],
    error_logs: [],
    api_request_logs: []
  };

  async function runQuery<T extends Record<string, any> = any>(
    sqlRaw: string,
    params: any[] = []
  ): Promise<QueryResult<T>> {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('SELECT * FROM employees WHERE id = $1')) {
      const rows = state.employees.filter((e) => e.id === params[0]);
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT id, role, status FROM employees WHERE id <> $1')) {
      const rows = state.employees
        .filter((e) => e.id !== params[0])
        .map((e) => ({ id: e.id, role: e.role, status: e.status }));
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('UPDATE employees SET status = $2')) {
      const emp = state.employees.find((e) => e.id === params[0]);
      if (emp) {
        emp.status = params[1];
        emp.updated_at = new Date(params[2]);
      }
      return { rows: [], rowCount: emp ? 1 : 0 };
    }

    if (sql.startsWith('UPDATE users SET status = $2')) {
      const usr = state.users.find((u) => u.id === params[0]);
      if (usr) {
        usr.status = params[1];
        usr.updated_at = new Date(params[2]);
      }
      return { rows: [], rowCount: usr ? 1 : 0 };
    }

    if (sql.includes('UPDATE sessions SET') && sql.includes('is_revoked')) {
      for (const s of state.sessions) {
        if (s.employee_id === params[0]) s.is_revoked = true;
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('DELETE FROM sessions WHERE employee_id = $1')) {
      state.sessions = state.sessions.filter((s) => s.employee_id !== params[0]);
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO activity_log')) {
      state.activity_log.push({
        id: params[0],
        actor_id: params[1],
        actor_name: params[2],
        actor_role: params[3],
        action: params[4],
        entity_type: params[5],
        entity_id: params[6],
        details: params[7],
        changes: params[8],
        created_at: new Date().toISOString()
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO sheets_mirror_outbox')) {
      state.sheets_mirror_outbox.push({ id: params[0], status: 'pending' });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO error_logs')) {
      state.error_logs.push({
        id: params[0],
        category: params[1] || 'frontend',
        source: params[2] || 'client:app',
        message: params[3] || 'error',
        severity: 'error',
        status: 'open',
        created_at: new Date().toISOString()
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM sheets_mirror_outbox')) {
      return {
        rows: [
          {
            pending_cnt: 0,
            retry_cnt: 0,
            processing_cnt: 0,
            dead_letter_cnt: 0,
            failed_cnt: 0,
            completed_cnt: state.sheets_mirror_outbox.length,
            cancelled_cnt: 0,
            stale_locked_cnt: 0
          }
        ] as any[],
        rowCount: 1
      };
    }

    if (sql.includes('SELECT NOW() AS server_time')) {
      return { rows: [{ server_time: new Date().toISOString(), db_name: 'neondb_mock' }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('SELECT key, value FROM settings')) {
      return { rows: state.settings as any[], rowCount: state.settings.length };
    }

    if (sql.includes('FROM sync_checkpoints')) {
      return { rows: state.sync_checkpoints as any[], rowCount: state.sync_checkpoints.length };
    }

    if (sql.includes('FROM sync_log')) {
      return { rows: state.sync_log as any[], rowCount: state.sync_log.length };
    }

    if (sql.includes('FROM error_logs')) {
      if (sql.includes('COUNT(*)')) {
        return {
          rows: [
            {
              open_cnt: state.error_logs.length,
              critical_open_cnt: 0,
              resolved_cnt: 0,
              total_cnt: state.error_logs.length
            }
          ] as any[],
          rowCount: 1
        };
      }
      return { rows: state.error_logs as any[], rowCount: state.error_logs.length };
    }

    if (sql.includes('FROM api_request_logs')) {
      if (sql.includes('COUNT(*)')) {
        return {
          rows: [
            {
              total_cnt: 12,
              success_cnt: 9,
              error_cnt: 3,
              status_2xx_cnt: 9,
              status_4xx_cnt: 1,
              status_5xx_cnt: 1,
              rate_limit_429_cnt: 1,
              network_error_cnt: 0,
              avg_duration_ms: 42,
              max_duration_ms: 190
            }
          ] as any[],
          rowCount: 1
        };
      }
      return { rows: state.api_request_logs as any[], rowCount: state.api_request_logs.length };
    }

    if (sql.includes('FROM activity_log')) {
      return { rows: state.activity_log as any[], rowCount: state.activity_log.length };
    }

    if (sql.includes('FROM sync_locks')) {
      return { rows: state.sync_locks as any[], rowCount: state.sync_locks.length };
    }

    if (sql.includes('pg_stat_statements')) {
      return { rows: [] as any[], rowCount: 0 };
    }

    if (sql.startsWith('SELECT COUNT(*)::int AS cnt FROM reservations')) {
      return { rows: [{ cnt: state.reservations.length }] as any[], rowCount: 1 };
    }

    return { rows: [] as any[], rowCount: 0 };
  }

  const client: DbClient = {
    query: runQuery
  };

  return {
    state,
    query: runQuery,
    withTransaction: async <T>(fn: (c: DbClient) => Promise<T>) => fn(client)
  };
}

const DEV_SESSION: AuthSession = {
  tokenHash: 'tok-dev-1',
  employeeId: 'EMP_DEV_1',
  username: 'devlead',
  role: 'developer',
  user: {
    id: 'EMP_DEV_1',
    name: 'Dev Lead',
    username: 'devlead',
    role: 'developer',
    permissions: ['all'],
    status: 'active',
    phone: '0500000009',
    email: 'dev@rentalgate.net',
    jobTitle: 'Developer',
    lastActivity: '2026-12-09T00:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z'
  },
  expiresAt: new Date(Date.now() + 3600_000).toISOString()
};

const GM_SESSION: AuthSession = {
  tokenHash: 'tok-gm-1',
  employeeId: 'EMP_GM_1',
  username: 'gm1',
  role: 'general_manager',
  user: {
    id: 'EMP_GM_1',
    name: 'General Manager',
    username: 'gm1',
    role: 'general_manager',
    permissions: ['manage_employees', 'view_reservations'],
    status: 'active',
    phone: '0500000002',
    email: 'gm@rentalgate.net',
    jobTitle: 'General Manager',
    lastActivity: '2026-12-09T00:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z'
  },
  expiresAt: new Date(Date.now() + 3600_000).toISOString()
};

test('Pure Sync State Machine: 7 verified stages never mark future steps complete early and collapse preserves active sync', () => {
  assert.equal(SYNC_STAGES.length, 7);

  const s0 = createInitialSyncSnapshot();
  assert.equal(computePullButtonMode(s0), 'idle');

  const pConnecting = mapBackendPhaseToSyncState('verifying_connection', true);
  assert.equal(pConnecting.lifecycleState, 'CONNECTING');
  assert.equal(pConnecting.stageOrder, 1);

  const stageProg1 = computeSyncStagesProgress({
    ...s0,
    lifecycleState: pConnecting.lifecycleState,
    stageOrder: pConnecting.stageOrder
  });
  assert.equal(stageProg1.stages[0].status, 'done');
  assert.equal(stageProg1.stages[1].status, 'active');
  assert.equal(stageProg1.stages[2].status, 'pending');
  assert.equal(stageProg1.stages[6].status, 'pending');
  assert.ok(stageProg1.percent > 0 && stageProg1.percent < 100);

  const collapsedActive = {
    ...s0,
    lifecycleState: 'FETCHING' as const,
    stageOrder: 2,
    isSyncing: true,
    isCollapsed: true,
    fetchedCount: 45,
    totalExpected: 100
  };
  assert.equal(computePullButtonMode(collapsedActive), 'mini-car');
  assert.ok(getSyncStageSubtitle(collapsedActive, 'ar').includes('45 / 100'));

  const finishingProg = computeSyncStagesProgress({
    ...collapsedActive,
    lifecycleState: 'VERIFYING',
    stageOrder: 6,
    totalExpected: 100,
    fetchedCount: 100,
    processedCount: 100
  });
  assert.equal(finishingProg.percent, 99);
  assert.equal(finishingProg.isIndeterminate, true);
  assert.equal(finishingProg.stages[5].status, 'done');
  assert.equal(finishingProg.stages[6].status, 'active');

  const doneProg = computeSyncStagesProgress({
    ...collapsedActive,
    lifecycleState: 'COMPLETED',
    stageOrder: 6
  });
  assert.equal(doneProg.percent, 100);
  assert.ok(doneProg.stages.every((st) => st.status === 'done'));

  assert.equal(formatElapsedSeconds(1000, 4200, 'ar'), '3.2 ث');
  assert.equal(formatElapsedSeconds(1000, 4200, 'en'), '3.2s');
});

test('Pure Send Button State Machine: never shows sent before BACKEND_SUCCESS and prevents duplicate submission', () => {
  let state = { phase: 'idle' as const, errorMessage: '' };
  let s1 = reduceSendButtonState(state, { type: 'SUBMIT' });
  assert.equal(s1.phase, 'loading');

  // Re-submitting while loading does not change state
  const sDup = reduceSendButtonState(s1, { type: 'SUBMIT' });
  assert.strictEqual(sDup, s1);

  // Error prevents sent state and stores error message
  const sErr = reduceSendButtonState(s1, { type: 'BACKEND_ERROR', message: 'فشل الحفظ' });
  assert.equal(sErr.phase, 'error');
  assert.equal(sErr.errorMessage, 'فشل الحفظ');

  // Cannot jump directly from error/idle to sent without BACKEND_SUCCESS after SUBMIT
  const invalidSent = reduceSendButtonState(sErr, { type: 'BACKEND_SUCCESS' });
  assert.equal(invalidSent.phase, 'error');

  // Retry succeeds only after loading -> BACKEND_SUCCESS
  const sRetryLoading = reduceSendButtonState(sErr, { type: 'SUBMIT' });
  assert.equal(sRetryLoading.phase, 'loading');
  const sSent = reduceSendButtonState(sRetryLoading, { type: 'BACKEND_SUCCESS' });
  assert.equal(sSent.phase, 'sent');
});

test('Pure Employee Switch Policy & Dev Control Pool Normalization helpers', () => {
  const dev = { id: 'D1', role: 'developer', status: 'active', permissions: ['all'] };
  const gm1 = { id: 'GM1', role: 'general_manager', status: 'active', permissions: ['manage_employees'] };
  const emp1 = { id: 'E1', role: 'booking_agent', status: 'active', permissions: [] };

  const selfRes = evaluateEmployeeSwitchPolicy(dev, dev, 'disabled', [dev, gm1, emp1]);
  assert.equal(selfRes.allowed, false);
  assert.equal(selfRes.reasonCode, 'SELF_DISABLE_BLOCKED');

  const nonDevOnDev = evaluateEmployeeSwitchPolicy(gm1, dev, 'disabled', [dev, gm1, emp1]);
  assert.equal(nonDevOnDev.allowed, false);
  assert.equal(nonDevOnDev.reasonCode, 'DEVELOPER_PROTECTED');

  const lastGm = evaluateEmployeeSwitchPolicy(dev, gm1, 'disabled', [dev, gm1, emp1]);
  assert.equal(lastGm.allowed, false);
  assert.equal(lastGm.reasonCode, 'LAST_GM_PROTECTED');

  const validEmp = evaluateEmployeeSwitchPolicy(dev, emp1, 'disabled', [dev, gm1, emp1]);
  assert.equal(validEmp.allowed, true);

  const normalized = normalizeDevControlPoolMetrics(
    { totalCount: 10, idleCount: 7, waitingCount: 2, avgQueryTimeMs: 14, maxQueryTimeMs: 210, totalQueriesExecuted: 500, poolRecoveryCount: 1 },
    [{ at: '2026-12-09T10:00:00Z', durationMs: 310, query: 'SELECT * FROM reservations' }]
  );
  assert.equal(normalized.totalConnections, 10);
  assert.equal(normalized.idleConnections, 7);
  assert.equal(normalized.activeConnections, 3);
  assert.equal(normalized.waitingRequests, 2);
  assert.equal(normalized.avgQueryMs, 14);
  assert.equal(normalized.maxQueryMs, 210);
  assert.equal(normalized.totalQueries, 500);
  assert.equal(normalized.recoveryCount, 1);
  assert.equal(normalized.recentSlowQueries[0].timestamp, '2026-12-09T10:00:00Z');
  assert.equal(normalized.recentSlowQueries[0].snippet, 'SELECT * FROM reservations');
});

test('Backend disableEmployee: enforces self/last-GM/last-Dev/OCC guards, revokes sessions, preserves records, logs status diff', async () => {
  const exec = createUpgradeMockExecutor();
  const baseUpdated = new Date('2026-12-01T12:00:00.000Z');
  exec.state.employees.push(
    {
      id: 'EMP_DEV_1',
      name: 'Dev Lead',
      username: 'devlead',
      role: 'developer',
      permissions: ['all'],
      status: 'active',
      updated_at: baseUpdated
    },
    {
      id: 'EMP_GM_1',
      name: 'General Manager',
      username: 'gm1',
      role: 'general_manager',
      permissions: ['manage_employees'],
      status: 'active',
      updated_at: baseUpdated
    },
    {
      id: 'EMP_AGENT_1',
      name: 'Booking Agent',
      username: 'agent1',
      role: 'booking_agent',
      permissions: [],
      status: 'active',
      updated_at: baseUpdated
    }
  );
  exec.state.sessions.push({ id: 'S1', employee_id: 'EMP_AGENT_1' });
  exec.state.reservations.push({ id: 'R1', assigned_to: 'EMP_AGENT_1' });

  // 1. Self-disable blocked
  await assert.rejects(
    () => disableEmployee(exec, DEV_SESSION, { employeeId: 'EMP_DEV_1', status: 'disabled' }),
    /FORBIDDEN/
  );

  // 2. Non-developer trying to toggle developer blocked
  await assert.rejects(
    () => disableEmployee(exec, GM_SESSION, { employeeId: 'EMP_DEV_1', status: 'disabled' }),
    /FORBIDDEN/
  );

  // 3. Disabling last active general_manager blocked
  await assert.rejects(
    () => disableEmployee(exec, DEV_SESSION, { employeeId: 'EMP_GM_1', status: 'disabled' }),
    /FORBIDDEN/
  );

  // 4. Stale expectedUpdatedAt rejected with OptimisticConflictError + serverRecord
  await assert.rejects(
    () =>
      disableEmployee(exec, DEV_SESSION, {
        employeeId: 'EMP_AGENT_1',
        status: 'disabled',
        expectedUpdatedAt: '2020-01-01T00:00:00.000Z'
      }),
    (err: any) => {
      assert.equal(err instanceof OptimisticConflictError, true);
      assert.equal(err.conflictDetails?.serverRecord?.id, 'EMP_AGENT_1');
      assert.equal(err.conflictDetails?.serverRecord?.status, 'active');
      return true;
    }
  );
  assert.equal(exec.state.employees.find((e) => e.id === 'EMP_AGENT_1')?.status, 'active');

  // 5. Valid disable succeeds, preserves row + reservations, revokes session, writes status diff audit log
  const updated = await disableEmployee(exec, DEV_SESSION, {
    employeeId: 'EMP_AGENT_1',
    status: 'disabled',
    expectedUpdatedAt: baseUpdated.toISOString()
  });
  assert.equal(updated.status, 'disabled');
  assert.equal(exec.state.employees.length, 3);
  assert.equal(exec.state.reservations.length, 1);
  assert.equal(exec.state.sessions[0].is_revoked, true);
  const statusAudit = exec.state.activity_log.find(
    (a) => a.entity_type === 'Employee' && a.entity_id === 'EMP_AGENT_1' && String(a.changes).includes('"status"')
  );
  assert.ok(statusAudit, 'Expected status diff activity_log entry');
});

test('Backend reportClientError & getDeveloperControlCenter expose normalized telemetry, memory, 2xx/4xx/5xx/429 & sync metrics', async () => {
  const exec = createUpgradeMockExecutor();
  const now = new Date().toISOString();
  exec.state.api_request_logs.push(
    { id: 'R1', request_id: 'Q1', correlation_id: 'C1', direction: 'inbound', endpoint: '/api', method: 'POST', status_code: 200, duration_ms: 25, actor_id: 'EMP_DEV_1', actor_role: 'developer', error_message: '', created_at: now },
    { id: 'R2', request_id: 'Q2', correlation_id: 'C2', direction: 'inbound', endpoint: '/api', method: 'POST', status_code: 400, duration_ms: 35, actor_id: 'EMP_DEV_1', actor_role: 'developer', error_message: 'bad', created_at: now },
    { id: 'R3', request_id: 'Q3', correlation_id: 'C3', direction: 'outbound', endpoint: 'https://rg/api', method: 'GET', status_code: 429, duration_ms: 110, actor_id: 'EMP_DEV_1', actor_role: 'developer', error_message: 'rate limit', created_at: now },
    { id: 'R4', request_id: 'Q4', correlation_id: 'C4', direction: 'outbound', endpoint: 'https://rg/api', method: 'GET', status_code: 502, duration_ms: 210, actor_id: 'EMP_DEV_1', actor_role: 'developer', error_message: 'gateway', created_at: now }
  );
  const rep = await reportClientError(exec, DEV_SESSION, {
    message: 'Uncaught ReferenceError: testErr',
    view: 'reservations',
    lineno: 42,
    colno: 7
  });
  assert.equal(rep.recorded, true);
  assert.equal(exec.state.error_logs.length, 1);
  assert.equal(exec.state.error_logs[0].category, 'frontend');

  const cc = await getDeveloperControlCenter(exec, DEV_SESSION, {});
  assert.ok(cc.overview.memory);
  assert.equal(typeof cc.overview.memory.heapUsedMb, 'number');
  assert.equal(typeof cc.database.pool.activeConnections, 'number');
  assert.equal(typeof cc.database.pool.avgQueryMs, 'number');
  assert.equal(typeof cc.database.pool.recoveryCount, 'number');
  assert.equal(cc.requestMonitor.summary.status2xxCount, 1);
  assert.equal(cc.requestMonitor.summary.status4xxCount, 2);
  assert.equal(cc.requestMonitor.summary.status5xxCount, 1);
  assert.equal(cc.requestMonitor.summary.rateLimit429Count, 1);
  assert.equal(typeof cc.sync.skippedCount, 'number');
  assert.equal(typeof cc.sync.duplicateSourceRowsSkipped, 'number');
  assert.equal(typeof cc.sync.missingLocalCount, 'number');
  assert.equal(getActiveSyncRunState(), null);
  assert.equal(typeof pullFromRentalGateDirect, 'function');
});

test('Uiverse Attribution, Vanilla/React Mirror Parity & App Constraints Hold', () => {
  const checks: Array<{ file: string; snippet: string }> = [
    { file: 'src/components/AnimatedSendButton.tsx', snippet: 'https://uiverse.io/marcelodolza/fat-zebra-11' },
    { file: 'src/components/AnimatedSendButton.module.css', snippet: 'MIT License, Copyright (c) marcelodolza (Marcelo Dolza)' },
    { file: 'src/components/EmployeeStatusSwitch.tsx', snippet: 'https://uiverse.io/_2944/weak-squid-36' },
    { file: 'src/components/EmployeeStatusSwitch.module.css', snippet: 'MIT License, Copyright (c) _2944 (Матвій Овчинніков)' },
    { file: 'src/components/RentalGateCarLoader.tsx', snippet: 'https://uiverse.io/FazlahmadHotaki/foolish-cheetah-12' },
    { file: 'src/components/RentalGateCarLoader.module.css', snippet: 'MIT License, Copyright (c) FazlahmadHotaki (Fazlahmad)' },
    { file: 'assets/css/uiverse-components.css', snippet: 'https://uiverse.io/FazlahmadHotaki/foolish-cheetah-12' },
    { file: 'assets/js/uiverseComponents.js', snippet: 'https://uiverse.io/_2944/weak-squid-36' },
    { file: 'assets/js/syncStateManager.js', snippet: 'https://uiverse.io/FazlahmadHotaki/foolish-cheetah-12' }
  ];
  for (const c of checks) {
    const content = readRepoFile(c.file);
    assert.ok(content.includes(c.snippet), `Missing Uiverse attribution "${c.snippet}" in ${c.file}`);
  }

  assert.ok(readRepoFile('assets/js/app.js') === readRepoFile('src/assets/js/app.js'), 'app.js mirror mismatch');
  assert.ok(readRepoFile('assets/js/employees.js') === readRepoFile('src/assets/js/employees.js'), 'employees.js mirror mismatch');
  assert.ok(readRepoFile('assets/js/core.js') === readRepoFile('backend/coreBridge.cjs'), 'core.js bridge mismatch');

  const appTsx = readRepoFile('src/App.tsx');
  assert.ok(appTsx.includes('data-testid="global-sync-overlay"'));
  assert.equal(appTsx.includes('motion/react'), false);
  assert.equal(appTsx.includes('lucide-react'), false);

  const indexHtml = readRepoFile('index.html');
  assert.equal(indexHtml.includes('chart.umd.min.js'), false);
});
