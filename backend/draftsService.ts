import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import type { DbExecutor } from './db.js';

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
    convertedEntityType: str(r.converted_entity_type),
    convertedEntityId: str(r.converted_entity_id),
    version: Math.max(1, Number(r.version || 1)),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at)
  };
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
      `SELECT * FROM workspace_drafts WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT 200`,
      params
    ),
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
  return { draft: mapDraftRow(res.rows[0]) };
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
    return { draft: mapDraftRow(ins.rows[0]), savedAt: new Date().toISOString() };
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
    return { draft: mapDraftRow(upd.rows[0]), savedAt: new Date().toISOString() };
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
  const target = str(payload.target || '').toLowerCase(); // 'knowledge' | 'follow_up' | 'problem' | 'my_day'
  if (!id) throw new Error('VALIDATION_ERROR: معرف المسودة مطلوب.');
  if (!['knowledge', 'follow_up', 'problem', 'my_day'].includes(target)) {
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

    if (target === 'knowledge') {
      targetEntityId = genId('KBA');
      await tx.query(
        `INSERT INTO kb_articles (
           id, title, content, content_format, category_id, info_type,
           tags_json, attachments_json, links_json,
           linked_entity_type, linked_entity_id, linked_reservation_number,
           version, created_by_id, created_by_name, updated_by_id, updated_by_name,
           created_at, updated_at
         ) VALUES ($1,$2,$3,'markdown',$4,'general',$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,1,$11,$12,$11,$12,NOW(),NOW())`,
        [
          targetEntityId, title, content, str(d.category) || 'cat_general',
          JSON.stringify(parseArray(d.tags_json)),
          JSON.stringify(parseArray(d.attachments_json)),
          JSON.stringify(parseArray(d.links_json)),
          str(d.linked_entity_type), str(d.linked_entity_id), str(d.linked_reservation_number),
          session.user.id, session.user.name
        ]
      );
    } else if (target === 'follow_up') {
      const resNum = str(payload.reservationNumber || d.linked_reservation_number);
      let resId = str(d.linked_entity_id);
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
      const rawResNum = str(d.linked_reservation_number);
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
      } else if (str(d.linked_entity_id)) {
        const rrById = await tx.query<any>(
          `SELECT id, customer_name FROM reservations WHERE deleted_at IS NULL AND id = $1 LIMIT 1`,
          [str(d.linked_entity_id)]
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
        [targetEntityId, session.user.id, title, content, todayYmd, str(d.linked_entity_id), str(d.linked_reservation_number)]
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
    return {
      converted: true,
      target,
      targetEntityId,
      draft: mapDraftRow(upd.rows[0])
    };
  });
}
