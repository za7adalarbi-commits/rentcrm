import test from 'node:test';
import assert from 'node:assert/strict';
import { crmCore, type AuthSession } from '../backend/auth';
import type { DbClient, DbExecutor, QueryResult, QueryResultRow } from '../backend/db';
import { getCreatedPickupFollowUps, getDashboard } from '../backend/queries';

function makeSession(user: {
  id: string;
  name: string;
  role: 'agent' | 'supervisor' | 'general_manager' | 'developer';
  permissions?: Record<string, any> | string[];
}): AuthSession {
  const uname = user.id.toLowerCase();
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
      permissions: user.permissions || {}
    } as any
  };
}

function sampleQueueRows() {
  return [
    {
      id: 'RES_Q1',
      reservationNumber: 'C1001',
      sourceReservationId: '9001',
      customerName: 'أحمد العتيبي',
      customerPhone: '0551112233',
      companyName: 'بدجت',
      branchName: 'الرياض',
      carName: 'هيونداي إلنترا 2025',
      startDate: '2026-12-14',
      endDate: '2026-12-17',
      totalAmount: 950,
      internalStatus: 'تم الإنشاء',
      originalStatusCode: 'CREATED',
      createdWorkflowState: 'created',
      createdClaimedById: '',
      createdClaimedByName: '',
      createdClaimedAt: null,
      createdAt: '2026-12-14T08:00:00.000Z'
    },
    {
      id: 'RES_Q2',
      reservationNumber: 'C1002',
      sourceReservationId: '9002',
      customerName: 'سارة القحطاني',
      customerPhone: '0554445566',
      companyName: 'الوفاق',
      branchName: 'جدة',
      carName: 'تويوتا كامري 2025',
      startDate: '2026-12-15',
      endDate: '2026-12-18',
      totalAmount: 1400,
      internalStatus: 'تم الإنشاء',
      originalStatusCode: 'CREATED',
      createdWorkflowState: 'claimed',
      createdClaimedById: 'EMP_A1',
      createdClaimedByName: 'موظف 1',
      createdClaimedAt: '2026-12-14T09:15:00.000Z',
      createdAt: '2026-12-14T07:30:00.000Z'
    },
    {
      id: 'RES_Q3',
      reservationNumber: 'C1003',
      sourceReservationId: '9003',
      customerName: 'خالد الدوسري',
      customerPhone: '0507778899',
      companyName: 'المفتاح',
      branchName: 'الدمام',
      carName: 'كيا K5 2025',
      startDate: '2026-12-16',
      endDate: '2026-12-20',
      totalAmount: 1850,
      internalStatus: 'تم الإنشاء',
      originalStatusCode: 'CREATED',
      createdWorkflowState: 'claimed',
      createdClaimedById: 'EMP_A2',
      createdClaimedByName: 'موظف 2',
      createdClaimedAt: '2026-12-14T10:00:00.000Z',
      createdAt: '2026-12-14T06:00:00.000Z'
    },
    {
      id: 'RES_STD',
      reservationNumber: 'B5001',
      customerName: 'نواف الشهري',
      companyName: 'بدجت',
      branchName: 'الرياض',
      startDate: '2026-12-14',
      totalAmount: 700,
      internalStatus: 'تم الحجز',
      originalStatusCode: 'CONFIRMED',
      createdWorkflowState: '',
      createdAt: '2026-12-14T05:00:00.000Z'
    },
    {
      id: 'RES_DEL',
      reservationNumber: 'C1099',
      customerName: 'محذوف',
      companyName: 'بدجت',
      branchName: 'الرياض',
      startDate: '2026-12-14',
      totalAmount: 300,
      internalStatus: 'تم الإنشاء',
      originalStatusCode: 'CREATED',
      createdWorkflowState: 'created',
      deletedAt: '2026-12-14T05:30:00.000Z'
    }
  ];
}

test('1. computeCreatedQueueStats scopes counts accurately by role & excludes non-pending or deleted bookings', () => {
  const rows = sampleQueueRows();

  const supStats = crmCore.computeCreatedQueueStats(rows, { role: 'supervisor', employeeId: 'EMP_SUP' });
  assert.deepEqual(supStats, {
    total: 3,
    unclaimedCount: 1,
    myClaimedCount: 0,
    teamClaimedCount: 2,
    claimedCount: 2
  });

  const ag1Stats = crmCore.computeCreatedQueueStats(rows, { role: 'agent', employeeId: 'EMP_A1' });
  assert.deepEqual(ag1Stats, {
    total: 2,
    unclaimedCount: 1,
    myClaimedCount: 1,
    teamClaimedCount: 1,
    claimedCount: 1
  });

  const unscopedStats = crmCore.computeCreatedQueueStats(rows, {});
  assert.equal(unscopedStats.total, 3);
  assert.equal(unscopedStats.unclaimedCount, 1);
  assert.equal(unscopedStats.claimedCount, 2);
});

test('2. filterCreatedReservations supports claimStatus=claimed, employeeId, company/branch, date range, claimedAt sort, and prioritizeUnclaimed', () => {
  const rows = sampleQueueRows();

  // Privileged viewer filtering claimed only
  const claimedSup = crmCore.filterCreatedReservations(
    rows,
    { claimStatus: 'claimed' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(claimedSup.map((r: any) => r.id), ['RES_Q2', 'RES_Q3']);

  // Privileged viewer filtering specific employee
  const byEmp2 = crmCore.filterCreatedReservations(
    rows,
    { employeeId: 'EMP_A2' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(byEmp2.map((r: any) => r.id), ['RES_Q3']);

  // Non-privileged agent sees only own claimed when restrictAgentPickup=true and claimStatus=claimed
  const claimedAg1 = crmCore.filterCreatedReservations(
    rows,
    { claimStatus: 'claimed', restrictAgentPickup: true },
    { role: 'agent', employeeId: 'EMP_A1' }
  );
  assert.deepEqual(claimedAg1.map((r: any) => r.id), ['RES_Q2']);

  // Company + branch + explicit start_date range filter
  const filteredRange = crmCore.filterCreatedReservations(
    rows,
    { company: 'الوفاق', branch: 'جدة', dateField: 'start_date', dateFrom: '2026-12-15', dateTo: '2026-12-15' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(filteredRange.map((r: any) => r.id), ['RES_Q2']);

  // Default created_at date filter (Riyadh TZ) matches RES_Q2 pulled on 2026-12-14
  const filteredCreatedAt = crmCore.filterCreatedReservations(
    rows,
    { company: 'الوفاق', branch: 'جدة', dateFrom: '2026-12-14', dateTo: '2026-12-14' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(filteredCreatedAt.map((r: any) => r.id), ['RES_Q2']);

  // Default priority ordering puts unclaimed first
  const prioritized = crmCore.filterCreatedReservations(
    [rows[1], rows[0], rows[2]],
    { prioritizeUnclaimed: true },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.equal(prioritized[0].id, 'RES_Q1');

  // Explicit sort by claimedAt descending places most recently claimed first
  const sortedByClaimed = crmCore.filterCreatedReservations(
    rows,
    { claimStatus: 'claimed', sortBy: 'claimedAt', sortDir: 'desc' },
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.deepEqual(sortedByClaimed.map((r: any) => r.id), ['RES_Q3', 'RES_Q2']);
});

test('3. computeDashboardMetrics exposes live createdQueueCount breakdown while isolating kpis.created and totalReservations', () => {
  const rows = sampleQueueRows();

  const metricsSup = crmCore.computeDashboardMetrics(
    rows,
    [],
    [],
    [],
    { start: '', end: '' },
    '2026-12-14',
    { role: 'supervisor', employeeId: 'EMP_SUP' }
  );
  assert.equal(metricsSup.kpis.totalReservations, 1);
  assert.equal(metricsSup.kpis.created, 0);
  assert.equal(metricsSup.kpis.createdQueueCount, 3);
  assert.equal(metricsSup.kpis.createdUnclaimedCount, 1);
  assert.equal(metricsSup.kpis.createdMyClaimedCount, 0);
  assert.equal(metricsSup.kpis.createdTeamClaimedCount, 2);

  const metricsAg1 = crmCore.computeDashboardMetrics(
    rows,
    [],
    [],
    [],
    { start: '', end: '' },
    '2026-12-14',
    { role: 'agent', employeeId: 'EMP_A1' }
  );
  assert.equal(metricsAg1.kpis.totalReservations, 1);
  assert.equal(metricsAg1.kpis.createdQueueCount, 2);
  assert.equal(metricsAg1.kpis.createdUnclaimedCount, 1);
  assert.equal(metricsAg1.kpis.createdMyClaimedCount, 1);
  assert.equal(metricsAg1.kpis.createdTeamClaimedCount, 1);
});

test('4. Backend getDashboard returns createdQueueCount breakdown & respects sub-section RBAC', async () => {
  const createSpyExec = (createdStatsRow: any): DbExecutor => ({
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      if (s.includes('unclaimed_cnt') && s.includes('my_claimed_cnt') && s.includes('team_claimed_cnt')) {
        return { rows: [createdStatsRow] as unknown as T[], rowCount: 1 };
      }
      if (s.includes('total_cnt') && s.includes('today_cnt')) {
        return { rows: [{ total_cnt: 4, active_cnt: 3, today_cnt: 1, cancelled_cnt: 0, rejected_cnt: 0 }] as unknown as T[], rowCount: 1 };
      }
      return { rows: [] as unknown as T[], rowCount: 0 };
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (q, p) => this.query(q, p) });
    }
  });

  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });
  const resSup = await getDashboard(
    createSpyExec({ total_cnt: '5', unclaimed_cnt: '2', my_claimed_cnt: '1', team_claimed_cnt: '3' }),
    sup,
    { forceRefresh: true, todayDate: '2026-12-14' }
  );
  assert.equal(resSup.kpis.createdQueueCount, 5);
  assert.equal(resSup.kpis.createdUnclaimedCount, 2);
  assert.equal(resSup.kpis.createdMyClaimedCount, 1);
  assert.equal(resSup.kpis.createdTeamClaimedCount, 3);

  const restrictedAgent = makeSession({
    id: 'EMP_RST',
    name: 'مقيد',
    role: 'agent',
    permissions: ['view_dashboard', 'perms_subsections_configured', 'sub_view_res_all']
  });
  const resRestricted = await getDashboard(
    createSpyExec({ total_cnt: '5', unclaimed_cnt: '2', my_claimed_cnt: '1', team_claimed_cnt: '3' }),
    restrictedAgent,
    { forceRefresh: true, todayDate: '2026-12-14' }
  );
  assert.equal(resRestricted.kpis.createdQueueCount, 0);
  assert.equal(resRestricted.kpis.createdUnclaimedCount, 0);
  assert.equal(resRestricted.kpis.createdMyClaimedCount, 0);
});

test('5. Backend getCreatedPickupFollowUps applies filters, sorting, facets, and counts cleanly', async () => {
  const captured: Array<{ sql: string; params: any[] }> = [];
  const exec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const cleanSql = String(sql).replace(/\s+/g, ' ').trim();
      captured.push({ sql: cleanSql, params });

      if (cleanSql.startsWith('SELECT COUNT(*)::text AS cnt FROM reservations r')) {
        return { rows: [{ cnt: '1' }] as unknown as T[], rowCount: 1 };
      }
      if (cleanSql.startsWith('SELECT r.*,')) {
        return {
          rows: [
            {
              id: 'RES_Q2',
              reservation_number: 'C1002',
              source_reservation_id: '9002',
              customer_name: 'سارة القحطاني',
              customer_phone: '0554445566',
              company_name: 'الوفاق',
              branch_name: 'جدة',
              car_name: 'تويوتا كامري',
              start_date: '2026-12-15',
              end_date: '2026-12-18',
              total_amount: 1400,
              original_status_code: 'CREATED',
              original_status_ar: 'تم الإنشاء',
              internal_status: 'تم الإنشاء',
              created_workflow_state: 'claimed',
              created_claimed_by_id: 'EMP_A1',
              created_claimed_by_name: 'موظف 1',
              created_claimed_at: '2026-12-14T09:15:00.000Z',
              assigned_employee_ids: ['EMP_A1'],
              assigned_employee_names: ['موظف 1'],
              status_history: [],
              is_followed: false,
              followups_count: 0,
              created_at: '2026-12-14T07:30:00.000Z',
              updated_at: '2026-12-14T09:15:00.000Z'
            }
          ] as unknown as T[],
          rowCount: 1
        };
      }
      if (cleanSql.includes('unclaimed_cnt') && cleanSql.includes('team_claimed_cnt')) {
        return {
          rows: [{ total_cnt: '3', unclaimed_cnt: '1', my_claimed_cnt: '0', team_claimed_cnt: '2' }] as unknown as T[],
          rowCount: 1
        };
      }
      if (cleanSql.startsWith('SELECT DISTINCT company_name')) {
        return { rows: [{ company_name: 'بدجت' }, { company_name: 'الوفاق' }] as unknown as T[], rowCount: 2 };
      }
      if (cleanSql.startsWith('SELECT DISTINCT branch_name')) {
        return { rows: [{ branch_name: 'الرياض' }, { branch_name: 'جدة' }] as unknown as T[], rowCount: 2 };
      }
      return { rows: [] as unknown as T[], rowCount: 0 };
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (q, p) => this.query(q, p) });
    }
  };

  const sup = makeSession({ id: 'EMP_SUP', name: 'المشرف', role: 'supervisor' });
  const result = await getCreatedPickupFollowUps(exec, sup, {
    claimStatus: 'claimed',
    company: 'الوفاق',
    branch: 'جدة',
    dateFrom: '2026-12-14',
    dateTo: '2026-12-20',
    employeeId: 'EMP_A1',
    sortBy: 'totalAmount',
    sortDir: 'asc'
  });

  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 'RES_Q2');
  assert.deepEqual(result.facets, {
    companies: ['بدجت', 'الوفاق'],
    branches: ['الرياض', 'جدة']
  });
  assert.deepEqual(result.counts, {
    total: 3,
    unclaimedCount: 1,
    myClaimedCount: 0,
    teamClaimedCount: 2,
    claimedCount: 2
  });

  const listQuery = captured.find((q) => q.sql.startsWith('SELECT r.*,'));
  assert.ok(listQuery, 'List query must execute');
  assert.ok(listQuery.sql.includes('r.company_name = $'));
  assert.ok(listQuery.sql.includes('r.branch_name = $'));
  assert.ok(listQuery.sql.includes('r.created_claimed_by_id = $'));
  assert.ok(listQuery.sql.includes('ORDER BY r.total_amount ASC NULLS LAST'));
});
