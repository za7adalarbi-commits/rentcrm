import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import { runWithSavepoint, type DbClient, type DbExecutor } from './db.js';

export const DRAFT_TYPES = [
  'note',
  'follow_up',
  'report',
  'knowledge',
  'reply',
  'problem_doc',
  'idea',
  'project'
] as const;

export type DraftType = typeof DRAFT_TYPES[number];

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function parseArray(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeDraftType(raw: unknown): DraftType {
  const s = str(raw).toLowerCase();
  return (DRAFT_TYPES as readonly string[]).includes(s) ? (s as DraftType) : 'note';
}

function isoOrStr(v: unknown): string {
  if (!v) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  return str(v);
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mapDraftRow(r: any) {
  return {
    id: str(r.id),
    userId: str(r.user_id),
    draftType: normalizeDraftType(r.draft_type),
    title: str(r.title),
    content: String(r.content ?? ''),
    category: str(r.category),
    tags: parseArray(r.tags_json).map((x) => str(x)).filter(Boolean),
    attachments: parseArray(r.attachments_json),
    links: parseArray(r.links_json).map((x) => str(x)).filter(Boolean),
    linkedEntityType: str(r.linked_entity_type),
    linkedEntityId: str(r.linked_entity_id),
    linkedReservationNumber: str(r.linked_reservation_number),
    status: str(r.status || 'draft'),
    isPinned: Boolean(r.is_pinned),
    pinnedAt: isoOrStr(r.pinned_at),
    convertedEntityType: str(r.converted_entity_type),
    convertedEntityId: str(r.converted_entity_id),
    version: Math.max(1, Number(r.version || 1)),
    createdAt: isoOrStr(r.created_at),
    updatedAt: isoOrStr(r.updated_at)
  };
}

export function mapReservationCardRow(r: any) {
  return {
    id: str(r.id),
    reservationNumber: str(r.reservation_number),
    sourceReservationId: str(r.source_reservation_id),
    externalId: str(r.source_reservation_id || r.external_id || ''),
    customerName: str(r.customer_name) || null,
    customerPhone: str(r.customer_phone) || null,
    customerEmail: str(r.customer_email) || null,
    carName: str(r.car_name) || null,
    plateNumber: str(r.plate_number) || null,
    companyName: str(r.company_name) || null,
    branchName: str(r.branch_name) || null,
    deliverBranchName: str(r.deliver_branch_name) || null,
    startDate: str(r.start_date).slice(0, 10) || null,
    startTime: str(r.start_time) || null,
    endDate: str(r.extended_until_date || r.end_date).slice(0, 10) || null,
    endTime: str(r.extended_until_time || r.end_time) || null,
    originalEndDate: str(r.end_date).slice(0, 10) || null,
    extendedUntilDate: str(r.extended_until_date).slice(0, 10) || null,
    originalStatusCode: str(r.original_status_code) || null,
    originalStatusAr: str(r.original_status_ar) || null,
    internalStatus: str(r.internal_status) || null,
    pickupTypeAr: str(r.pickup_type_ar) || null,
    returnTypeAr: str(r.return_type_ar) || null,
    paymentStatus: str(r.payment_status) || null,
    totalAmount: numOrNull(r.total_amount),
    paidAmount: numOrNull(r.paid_amount),
    hasExtensions: Boolean(r.has_extensions),
    extensionsCount: Number(r.extensions_count || 0),
    isAcceptedAndPaid: Boolean(r.has_paid_extension),
    hasProblem: Boolean(r.has_problem),
    linkedAt: isoOrStr(r.linked_created_at || '') || null,
    updatedAt: isoOrStr(r.updated_at) || null
  };
}

function isMissingRelationOrColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /42P01|42703|does not exist/i.test(msg);
}

async function fetchHydratedDraftReservations(executor: DbClient, draftId: string) {
  if (!draftId) return [];
  try {
    const res = await executor.query<any>(
      `SELECT r.id, r.reservation_number, r.source_reservation_id, r.customer_name,
              r.customer_phone, r.customer_email, r.car_name, r.plate_number,
              r.company_name, r.branch_name, r.deliver_branch_name,
              r.start_date, r.start_time, r.end_date, r.end_time,
              r.extended_until_date, r.extended_until_time,
              r.original_status_code, r.original_status_ar, r.internal_status,
              r.pickup_type_ar, r.return_type_ar, r.payment_status,
              r.total_amount, r.paid_amount, r.has_extensions, r.extensions_count,
              r.has_problem, r.updated_at,
              dr.created_at AS linked_created_at,
              EXISTS (
                SELECT 1 FROM extensions e
                WHERE e.reservation_id = r.id AND e.is_accepted_and_paid = TRUE
              ) AS has_paid_extension
         FROM draft_reservations dr
         JOIN reservations r ON r.id = dr.reservation_id
        WHERE dr.draft_id = $1
          AND r.deleted_at IS NULL
        ORDER BY dr.created_at ASC`,
      [draftId]
    );
    return (res.rows || []).map(mapReservationCardRow);
  } catch (err) {
    if (isMissingRelationOrColumnError(err)) return [];
    throw err;
  }
}

export async function getDrafts(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const params: any[] = [session.user.id];
  const clauses: string[] = ['user_id = $1'];

  const statusFilter = str(payload.status || 'draft').toLowerCase();
  if (statusFilter && statusFilter !== 'all') {
    params.push(statusFilter);
    clauses.push(`status = $${params.length}`);
  }
  const typeFilter = str(payload.draftType || '').toLowerCase();
  if (typeFilter && typeFilter !== 'all' && (DRAFT_TYPES as readonly string[]).includes(typeFilter)) {
    params.push(typeFilter);
    clauses.push(`draft_type = $${params.length}`);
  }
  const search = str(payload.search);
  if (search) {
    params.push(`%${search}%`);
    const sp = `$${params.length}`;
    clauses.push(`(title ILIKE ${sp} OR content ILIKE ${sp} OR category ILIKE ${sp} OR tags_json::text ILIKE ${sp} OR linked_reservation_number ILIKE ${sp})`);
  }
  const tag = str(payload.tag);
  if (tag) {
    params.push(JSON.stringify([tag]));
    clauses.push(`tags_json @> $${params.length}::jsonb`);
  }

  const [itemsRes, countsRes] = await Promise.all([
    executor.query<any>(
      `SELECT * FROM workspace_drafts WHERE ${clauses.join(' AND ')} ORDER BY COALESCE(is_pinned, FALSE) DESC, updated_at DESC LIMIT 200`,
      params
    ).catch((err) => {
      if (isMissingRelationOrColumnError(err)) {
        return executor.query<any>(
          `SELECT * FROM workspace_drafts WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT 200`,
          params
        );
      }
      throw err;
    }),
    executor.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'draft')::int AS draft_cnt,
         COUNT(*) FILTER (WHERE status = 'archived')::int AS archived_cnt,
         COUNT(*) FILTER (WHERE status = 'converted')::int AS converted_cnt,
         COUNT(*)::int AS total_cnt
       FROM workspace_drafts WHERE user_id = $1`,
      [session.user.id]
    ).catch(() => ({ rows: [{}] }))
  ]);

  const c = countsRes.rows?.[0] || {};
  return {
    items: (itemsRes.rows || []).map(mapDraftRow),
    counts: {
      draft: Number(c.draft_cnt || 0),
      archived: Number(c.archived_cnt || 0),
      converted: Number(c.converted_cnt || 0),
      total: Number(c.total_cnt || 0)
    }
  };
}

export async function getDraftById(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const res = await executor.query<any>(
    `SELECT * FROM workspace_drafts WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [id, session.user.id]
  );
  if (!res.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  const linkedReservations = await fetchHydratedDraftReservations(executor, id).catch(() => []);
  return {
    draft: mapDraftRow(res.rows[0]),
    linkedReservations
  };
}

export async function searchReservationsForDraft(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const rawQuery = str(payload.query || payload.q).replace(/^#+/, '').trim();
  const limit = Math.min(20, Math.max(1, Number(payload.limit || 10) || 10));
  if (!rawQuery) {
    return { query: '', items: [], total: 0 };
  }

  const userRole = String(session.user?.role || '').trim().toLowerCase();
  const userPerms = Array.isArray((session.user as any)?.permissions) ? (session.user as any).permissions : [];
  const canViewAll =
    ['developer', 'owner', 'general_manager', 'manager', 'supervisor', 'employee', 'staff'].includes(userRole) ||
    userPerms.includes('all') ||
    userPerms.includes('view_all_reservations');

  const likePattern = `%${rawQuery}%`;
  const prefixPattern = `${rawQuery}%`;
  const params: any[] = [rawQuery, prefixPattern, likePattern, limit];
  let scopeSql = 'WHERE r.deleted_at IS NULL';
  if (!canViewAll) {
    params.push(JSON.stringify([session.user.id]));
    scopeSql += ` AND r.assigned_employee_ids @> $${params.length}::jsonb`;
  }

  const res = await executor.query<any>(
    `SELECT r.id, r.reservation_number, r.source_reservation_id, r.customer_name,
            r.customer_phone, r.customer_email, r.car_name, r.plate_number,
            r.company_name, r.branch_name, r.deliver_branch_name,
            r.start_date, r.start_time, r.end_date, r.end_time,
            r.extended_until_date, r.extended_until_time,
            r.original_status_code, r.original_status_ar, r.internal_status,
            r.pickup_type_ar, r.return_type_ar, r.payment_status,
            r.total_amount, r.paid_amount, r.has_extensions, r.extensions_count,
            r.has_problem, r.updated_at,
            EXISTS (
              SELECT 1 FROM extensions e
              WHERE e.reservation_id = r.id AND e.is_accepted_and_paid = TRUE
            ) AS has_paid_extension
       FROM reservations r
       ${scopeSql}
        AND (
          r.reservation_number ILIKE $3
          OR r.source_reservation_id ILIKE $3
          OR r.customer_name ILIKE $3
          OR r.customer_phone ILIKE $3
          OR r.plate_number ILIKE $3
          OR r.car_name ILIKE $3
        )
      ORDER BY
        CASE
          WHEN r.reservation_number = $1 OR r.source_reservation_id = $1 THEN 0
          WHEN r.reservation_number ILIKE $2 OR r.source_reservation_id ILIKE $2 THEN 1
          ELSE 2
        END,
        r.updated_at DESC
      LIMIT $4`,
    params
  );

  const items = (res.rows || []).map(mapReservationCardRow);
  return {
    query: rawQuery,
    items,
    total: items.length
  };
}

export async function getDraftReservations(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const draftId = str(payload.draftId || payload.id);
  if (!draftId) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const ownerCheck = await executor.query<any>(
    `SELECT id FROM workspace_drafts WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [draftId, session.user.id]
  );
  if (!ownerCheck.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  const items = await fetchHydratedDraftReservations(executor, draftId);
  return { draftId, items };
}

export async function linkDraftReservation(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const draftId = str(payload.draftId || payload.id);
  const reservationId = str(payload.reservationId);
  const reservationNumber = str(payload.reservationNumber).replace(/^#+/, '');
  if (!draftId) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  if (!reservationId && !reservationNumber) {
    throw new Error('VALIDATION_ERROR: معرف الحجز أو رقم الحجز مطلوب.');
  }

  return executor.withTransaction(async (tx) => {
    const ownerCheck = await tx.query<any>(
      `SELECT id, linked_reservation_number, linked_entity_id FROM workspace_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [draftId, session.user.id]
    );
    const draftRow = ownerCheck.rows?.[0];
    if (!draftRow) throw new Error('NOT_FOUND: المسودة غير موجودة.');

    const resLookup = await tx.query<any>(
      `SELECT r.id, r.reservation_number, r.source_reservation_id, r.customer_name,
              r.customer_phone, r.customer_email, r.car_name, r.plate_number,
              r.company_name, r.branch_name, r.deliver_branch_name,
              r.start_date, r.start_time, r.end_date, r.end_time,
              r.extended_until_date, r.extended_until_time,
              r.original_status_code, r.original_status_ar, r.internal_status,
              r.pickup_type_ar, r.return_type_ar, r.payment_status,
              r.total_amount, r.paid_amount, r.has_extensions, r.extensions_count,
              r.has_problem, r.updated_at,
              EXISTS (
                SELECT 1 FROM extensions e
                WHERE e.reservation_id = r.id AND e.is_accepted_and_paid = TRUE
              ) AS has_paid_extension
         FROM reservations r
        WHERE r.deleted_at IS NULL
          AND ($1 <> '' AND r.id = $1 OR ($2 <> '' AND (r.reservation_number = $2 OR r.source_reservation_id = $2)))
        LIMIT 1`,
      [reservationId, reservationNumber]
    );
    const resRow = resLookup.rows?.[0];
    if (!resRow) throw new Error('NOT_FOUND: الحجز غير موجود في قاعدة البيانات.');

    const ins = await tx.query<any>(
      `INSERT INTO draft_reservations (id, draft_id, reservation_id, external_id, reservation_number, created_by_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (draft_id, reservation_id) DO NOTHING
       RETURNING id`,
      [
        genId('DRL'),
        draftId,
        str(resRow.id),
        str(resRow.source_reservation_id) || null,
        str(resRow.reservation_number),
        session.user.id
      ]
    );

    if (!str(draftRow.linked_reservation_number)) {
      await tx.query(
        `UPDATE workspace_drafts
            SET linked_entity_type = 'reservation',
                linked_entity_id = $3,
                linked_reservation_number = $4,
                updated_at = NOW()
          WHERE id = $1 AND user_id = $2`,
        [draftId, session.user.id, str(resRow.id), str(resRow.reservation_number)]
      );
    }

    const items = await fetchHydratedDraftReservations(tx, draftId);
    return {
      linked: true,
      alreadyLinked: !ins.rows?.[0],
      reservation: mapReservationCardRow(resRow),
      items
    };
  });
}

export async function unlinkDraftReservation(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const draftId = str(payload.draftId || payload.id);
  const reservationId = str(payload.reservationId);
  const reservationNumber = str(payload.reservationNumber).replace(/^#+/, '');
  if (!draftId) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  if (!reservationId && !reservationNumber) {
    throw new Error('VALIDATION_ERROR: معرف الحجز المطلوب إزالته مطلوب.');
  }

  return executor.withTransaction(async (tx) => {
    const ownerCheck = await tx.query<any>(
      `SELECT id, linked_reservation_number FROM workspace_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [draftId, session.user.id]
    );
    const draftRow = ownerCheck.rows?.[0];
    if (!draftRow) throw new Error('NOT_FOUND: المسودة غير موجودة.');

    await tx.query(
      `DELETE FROM draft_reservations
        WHERE draft_id = $1
          AND (($2 <> '' AND reservation_id = $2) OR ($3 <> '' AND reservation_number = $3))`,
      [draftId, reservationId, reservationNumber]
    );

    const items = await fetchHydratedDraftReservations(tx, draftId);
    if (
      str(draftRow.linked_reservation_number) &&
      (str(draftRow.linked_reservation_number) === reservationNumber ||
        !items.some((it) => it.reservationNumber === str(draftRow.linked_reservation_number)))
    ) {
      const next = items[0] || null;
      await tx.query(
        `UPDATE workspace_drafts
            SET linked_entity_type = $3,
                linked_entity_id = $4,
                linked_reservation_number = $5,
                updated_at = NOW()
          WHERE id = $1 AND user_id = $2`,
        [
          draftId,
          session.user.id,
          next ? 'reservation' : '',
          next ? next.id : '',
          next ? next.reservationNumber : ''
        ]
      );
    }

    return { unlinked: true, items };
  });
}

export async function toggleDraftPin(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const id = str(payload.id || payload.draftId);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const hasExplicit = typeof payload.isPinned === 'boolean';
  const upd = await executor.query<any>(
    hasExplicit
      ? `UPDATE workspace_drafts
            SET is_pinned = $3::boolean,
                pinned_at = CASE WHEN $3::boolean THEN NOW() ELSE NULL END,
                updated_at = NOW()
          WHERE id = $1 AND user_id = $2
          RETURNING *`
      : `UPDATE workspace_drafts
            SET is_pinned = NOT COALESCE(is_pinned, FALSE),
                pinned_at = CASE WHEN NOT COALESCE(is_pinned, FALSE) THEN NOW() ELSE NULL END,
                updated_at = NOW()
          WHERE id = $1 AND user_id = $2
          RETURNING *`,
    hasExplicit ? [id, session.user.id, payload.isPinned] : [id, session.user.id]
  );
  if (!upd.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  return { draft: mapDraftRow(upd.rows[0]) };
}

export async function saveDraft(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  const draftType = normalizeDraftType(payload.draftType || payload.draft_type);
  const title = str(payload.title);
  const content = String(payload.content ?? '');
  const category = str(payload.category);
  const tags = Array.isArray(payload.tags) ? payload.tags.map((x: unknown) => str(x)).filter(Boolean).slice(0, 20) : [];
  const attachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 20) : [];
  const links = Array.isArray(payload.links) ? payload.links.map((x: unknown) => str(x)).filter(Boolean).slice(0, 20) : [];
  const linkedEntityType = str(payload.linkedEntityType);
  const linkedEntityId = str(payload.linkedEntityId);
  const linkedReservationNumber = str(payload.linkedReservationNumber);
  const expectedVersion = payload.expectedVersion !== undefined ? Number(payload.expectedVersion) : undefined;

  if (!id) {
    const newId = genId('DRF');
    const ins = await executor.query<any>(
      `INSERT INTO workspace_drafts (
         id, user_id, draft_type, title, content, category,
         tags_json, attachments_json, links_json,
         linked_entity_type, linked_entity_id, linked_reservation_number,
         status, version, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,'draft',1,NOW(),NOW())
       RETURNING *`,
      [
        newId, session.user.id, draftType, title, content, category,
        JSON.stringify(tags), JSON.stringify(attachments), JSON.stringify(links),
        linkedEntityType, linkedEntityId, linkedReservationNumber
      ]
    );
    const created = mapDraftRow(ins.rows[0]);
    await recordDraftRevision(executor, created, 'create').catch(() => undefined);
    return { draft: created, savedAt: new Date().toISOString() };
  }

  return executor.withTransaction(async (tx) => {
    const curRes = await tx.query<any>(
      `SELECT * FROM workspace_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [id, session.user.id]
    );
    const cur = curRes.rows?.[0];
    if (!cur) throw new Error('NOT_FOUND: المسودة غير موجودة أو لا تملك صلاحية تعديلها.');
    const curVersion = Math.max(1, Number(cur.version || 1));
    if (expectedVersion !== undefined && Number.isFinite(expectedVersion) && expectedVersion > 0 && expectedVersion !== curVersion) {
      const err: any = new Error('CONFLICT_STALE_DATA: تم تعديل هذه المسودة في نافذة أخرى — يرجى مراجعة النسخة الأحدث.');
      err.conflictDetails = { serverDraft: mapDraftRow(cur), expectedVersion, serverVersion: curVersion };
      throw err;
    }

    const upd = await tx.query<any>(
      `UPDATE workspace_drafts SET
         draft_type = $3,
         title = $4,
         content = $5,
         category = $6,
         tags_json = $7::jsonb,
         attachments_json = $8::jsonb,
         links_json = $9::jsonb,
         linked_entity_type = $10,
         linked_entity_id = $11,
         linked_reservation_number = $12,
         version = version + 1,
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [
        id, session.user.id, draftType, title, content, category,
        JSON.stringify(tags), JSON.stringify(attachments), JSON.stringify(links),
        linkedEntityType, linkedEntityId, linkedReservationNumber
      ]
    );
    const updated = mapDraftRow(upd.rows[0]);
    await recordDraftRevision(tx, updated, str(payload.changeReason) || 'autosave');
    return { draft: updated, savedAt: new Date().toISOString() };
  });
}

async function recordDraftRevision(
  client: DbClient,
  draft: ReturnType<typeof mapDraftRow>,
  changeReason: string
): Promise<void> {
  if (!draft || !draft.id) return;
  await runWithSavepoint(client, 'draft_rev', async () => {
    await client.query(
      `INSERT INTO draft_revisions (id, draft_id, user_id, version, title, content, metadata, change_reason, created_at)
       VALUES ($1, $2, $3, $4::int, $5, $6, $7::jsonb, $8, NOW())
       ON CONFLICT (draft_id, version) DO NOTHING`,
      [
        genId('DREV'),
        draft.id,
        draft.userId || '',
        Math.max(1, Number(draft.version || 1)),
        draft.title || '',
        draft.content || '',
        JSON.stringify({
          draftType: draft.draftType,
          category: draft.category,
          tags: draft.tags,
          linkedReservationNumber: draft.linkedReservationNumber,
          status: draft.status
        }),
        str(changeReason || 'autosave').slice(0, 40)
      ]
    );
  }, undefined);
}

export async function getDraftRevisions(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const draftId = str(payload.draftId || payload.id);
  if (!draftId) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const ownerCheck = await executor.query<any>(
    `SELECT id FROM workspace_drafts WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [draftId, session.user.id]
  );
  if (!ownerCheck.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  const revRes = await executor.query<any>(
    `SELECT id, draft_id, version, title, content, metadata, change_reason, created_at
       FROM draft_revisions
      WHERE draft_id = $1
      ORDER BY version DESC
      LIMIT 30`,
    [draftId]
  );
  return {
    draftId,
    revisions: (revRes.rows || []).map((r: any) => ({
      id: str(r.id),
      draftId: str(r.draft_id),
      version: Number(r.version || 1),
      title: str(r.title),
      content: String(r.content ?? ''),
      metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {},
      changeReason: str(r.change_reason || 'autosave'),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at)
    }))
  };
}

export async function restoreDraftRevision(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const draftId = str(payload.draftId || payload.id);
  const revisionId = str(payload.revisionId);
  if (!draftId || !revisionId) {
    throw new Error('VALIDATION_ERROR: معرف المسودة ومعرف النسخة مطلوبان للاستعادة.');
  }
  return executor.withTransaction(async (tx) => {
    const own = await tx.query<any>(
      `SELECT id FROM workspace_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [draftId, session.user.id]
    );
    if (!own.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
    const revRes = await tx.query<any>(
      `SELECT * FROM draft_revisions WHERE id = $1 AND draft_id = $2 LIMIT 1`,
      [revisionId, draftId]
    );
    const rev = revRes.rows?.[0];
    if (!rev) throw new Error('NOT_FOUND: النسخة المطلوبة غير موجودة.');
    const upd = await tx.query<any>(
      `UPDATE workspace_drafts
          SET title = $3, content = $4, version = version + 1, updated_at = NOW()
        WHERE id = $1 AND user_id = $2
        RETURNING *`,
      [draftId, session.user.id, str(rev.title), String(rev.content ?? '')]
    );
    const restored = mapDraftRow(upd.rows[0]);
    await recordDraftRevision(tx, restored, `restore_v${Number(rev.version || 1)}`);
    return { draft: restored, restoredFromVersion: Number(rev.version || 1) };
  });
}

export async function duplicateDraft(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const curRes = await executor.query<any>(
    `SELECT * FROM workspace_drafts WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [id, session.user.id]
  );
  const cur = curRes.rows?.[0];
  if (!cur) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  const newId = genId('DRF');
  const copyTitle = `${str(cur.title) || 'مسودة بدون عنوان'} (نسخة)`;
  const ins = await executor.query<any>(
    `INSERT INTO workspace_drafts (
       id, user_id, draft_type, title, content, category,
       tags_json, attachments_json, links_json,
       linked_entity_type, linked_entity_id, linked_reservation_number,
       status, version, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,'draft',1,NOW(),NOW())
     RETURNING *`,
    [
      newId, session.user.id, cur.draft_type, copyTitle, cur.content, cur.category,
      JSON.stringify(parseArray(cur.tags_json)),
      JSON.stringify(parseArray(cur.attachments_json)),
      JSON.stringify(parseArray(cur.links_json)),
      cur.linked_entity_type, cur.linked_entity_id, cur.linked_reservation_number
    ]
  );
  return { draft: mapDraftRow(ins.rows[0]) };
}

export async function setDraftStatus(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}, nextStatus: 'draft' | 'archived') {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const upd = await executor.query<any>(
    `UPDATE workspace_drafts SET status = $3, version = version + 1, updated_at = NOW()
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, session.user.id, nextStatus]
  );
  if (!upd.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  return { draft: mapDraftRow(upd.rows[0]) };
}

export async function deleteDraft(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  const del = await executor.query<any>(
    `DELETE FROM workspace_drafts WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id, session.user.id]
  );
  if (!del.rows?.[0]) throw new Error('NOT_FOUND: المسودة غير موجودة.');
  return { deleted: true, id };
}

export async function convertDraft(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  const target = str(payload.target || '').toLowerCase(); // 'knowledge' | 'report' | 'follow_up' | 'problem' | 'my_day'
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  if (!['knowledge', 'report', 'follow_up', 'problem', 'my_day'].includes(target)) {
    throw new Error('VALIDATION_ERROR: نوع التحويل غير صالح.');
  }

  return executor.withTransaction(async (tx) => {
    const curRes = await tx.query<any>(
      `SELECT * FROM workspace_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [id, session.user.id]
    );
    const d = curRes.rows?.[0];
    if (!d) throw new Error('NOT_FOUND: المسودة غير موجودة.');
    const title = str(d.title) || 'عنصر محول من مسودة';
    const content = String(d.content ?? '');
    let targetEntityId = '';
    const todayYmd = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

    let effectiveResNum = str(payload.reservationNumber || d.linked_reservation_number);
    let effectiveResId = str(d.linked_entity_id);
    if (!effectiveResNum && !effectiveResId) {
      const linkedRows = await fetchHydratedDraftReservations(tx, id).catch(() => []);
      if (linkedRows[0]) {
        effectiveResNum = linkedRows[0].reservationNumber;
        effectiveResId = linkedRows[0].id;
      }
    }

    if (target === 'knowledge' || target === 'report') {
      targetEntityId = genId(target === 'report' ? 'KBR' : 'KBA');
      await tx.query(
        `INSERT INTO kb_articles (
           id, title, content, content_format, category_id, info_type,
           tags_json, attachments_json, links_json,
           linked_entity_type, linked_entity_id, linked_reservation_number,
           version, created_by_id, created_by_name, updated_by_id, updated_by_name,
           created_at, updated_at
         ) VALUES ($1,$2,$3,'markdown',$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,1,$12,$13,$12,$13,NOW(),NOW())`,
        [
          targetEntityId, title, content, str(d.category) || (target === 'report' ? 'cat_reports' : 'cat_general'),
          target === 'report' ? 'report' : 'general',
          JSON.stringify(parseArray(d.tags_json)),
          JSON.stringify(parseArray(d.attachments_json)),
          JSON.stringify(parseArray(d.links_json)),
          str(d.linked_entity_type) || (effectiveResId ? 'reservation' : ''),
          effectiveResId, effectiveResNum,
          session.user.id, session.user.name
        ]
      );
    } else if (target === 'follow_up') {
      const resNum = effectiveResNum;
      let resId = effectiveResId;
      let customerName = '';
      if (resNum) {
        resId = '';
        const rr = await tx.query<any>(
          `SELECT id, reservation_number, customer_name FROM reservations WHERE deleted_at IS NULL AND (reservation_number = $1 OR source_reservation_id = $1) LIMIT 1`,
          [resNum]
        );
        if (rr.rows?.[0]) {
          resId = str(rr.rows[0].id);
          customerName = str(rr.rows[0].customer_name);
        }
      } else if (resId) {
        const rrById = await tx.query<any>(
          `SELECT id, reservation_number, customer_name FROM reservations WHERE deleted_at IS NULL AND id = $1 LIMIT 1`,
          [resId]
        );
        if (rrById.rows?.[0]) {
          resId = str(rrById.rows[0].id);
          customerName = str(rrById.rows[0].customer_name);
        } else {
          resId = '';
        }
      }
      if (!resId) {
        throw new Error('VALIDATION_ERROR: لتحويل المسودة إلى متابعة يجب ربطها برقم حجز صحيح موجود في النظام.');
      }
      targetEntityId = genId('FU');
      await tx.query(
        `INSERT INTO follow_ups (id, reservation_id, reservation_number, customer_name, employee_id, employee_name, status, action, notes, follow_up_date, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'قيد المتابعة',$7,$8,$9,NOW(),NOW())`,
        [targetEntityId, resId, resNum, customerName, session.user.id, session.user.name, title.slice(0, 120), content || title, todayYmd]
      );
    } else if (target === 'problem') {
      targetEntityId = genId('PRB');
      const probNum = `PR-${Date.now().toString().slice(-5)}`;
      const rawResNum = effectiveResNum;
      let resolvedResId: string | null = null;
      let customerName = '';
      if (rawResNum) {
        const rr = await tx.query<any>(
          `SELECT id, customer_name FROM reservations WHERE deleted_at IS NULL AND (reservation_number = $1 OR source_reservation_id = $1) LIMIT 1`,
          [rawResNum]
        );
        if (rr.rows?.[0]) {
          resolvedResId = str(rr.rows[0].id);
          customerName = str(rr.rows[0].customer_name);
        }
      } else if (effectiveResId) {
        const rrById = await tx.query<any>(
          `SELECT id, customer_name FROM reservations WHERE deleted_at IS NULL AND id = $1 LIMIT 1`,
          [effectiveResId]
        );
        if (rrById.rows?.[0]) {
          resolvedResId = str(rrById.rows[0].id);
          customerName = str(rrById.rows[0].customer_name);
        }
      }
      await tx.query(
        `INSERT INTO problems (id, problem_number, reservation_id, reservation_number, customer_name, description, priority, status, created_by_id, created_by_name, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'متوسط','جديدة',$7,$8,NOW(),NOW())`,
        [targetEntityId, probNum, resolvedResId, rawResNum, customerName, `${title}\n\n${content}`.trim(), session.user.id, session.user.name]
      );
    } else if (target === 'my_day') {
      targetEntityId = genId('MDT');
      await tx.query(
        `INSERT INTO my_day_tasks (id, user_id, title, notes, priority, status, due_date, linked_reservation_id, linked_reservation_number, created_at, updated_at)
         VALUES ($1,$2,$3,$4,'normal','open',$5,$6,$7,NOW(),NOW())`,
        [targetEntityId, session.user.id, title, content, todayYmd, effectiveResId, effectiveResNum]
      );
    }

    const upd = await tx.query<any>(
      `UPDATE workspace_drafts SET
         status = 'converted',
         converted_entity_type = $3,
         converted_entity_id = $4,
         version = version + 1,
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [id, session.user.id, target, targetEntityId]
    );
    const convertedDraft = mapDraftRow(upd.rows[0]);
    await recordDraftRevision(tx, convertedDraft, `converted_${target}`);
    return {
      converted: true,
      target,
      targetEntityId,
      draft: convertedDraft
    };
  });
}
