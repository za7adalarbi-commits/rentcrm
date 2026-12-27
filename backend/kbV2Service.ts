import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import type { DbExecutor } from './db.js';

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

export const DEFAULT_KB_CATEGORIES = [
  { id: 'cat_general', nameAr: 'معلومات عامة', nameEn: 'General Info', icon: 'info', color: '#64748b', sortOrder: 1 },
  { id: 'cat_sop', nameAr: 'إجراءات العمل', nameEn: 'Procedures', icon: 'list', color: '#0ea5e9', sortOrder: 2 },
  { id: 'cat_solutions', nameAr: 'حلول المشكلات', nameEn: 'Troubleshooting', icon: 'wrench', color: '#f59e0b', sortOrder: 3 },
  { id: 'cat_companies', nameAr: 'شركات التأجير', nameEn: 'Rental Companies', icon: 'building', color: '#9e2a47', sortOrder: 4 },
  { id: 'cat_bookings', nameAr: 'معلومات الحجوزات', nameEn: 'Bookings Info', icon: 'calendar', color: '#8b5cf6', sortOrder: 5 },
  { id: 'cat_guides', nameAr: 'أدلة الاستخدام', nameEn: 'User Guides', icon: 'book', color: '#10b981', sortOrder: 6 },
  { id: 'cat_tech', nameAr: 'معلومات تقنية', nameEn: 'Technical Info', icon: 'cpu', color: '#3b82f6', sortOrder: 7 },
  { id: 'cat_api', nameAr: 'معلومات API', nameEn: 'API Docs', icon: 'code', color: '#ec4899', sortOrder: 8 },
  { id: 'cat_ideas', nameAr: 'أفكار ومشاريع', nameEn: 'Ideas & Projects', icon: 'sparkles', color: '#14b8a6', sortOrder: 9 },
  { id: 'cat_personal', nameAr: 'ملاحظات شخصية', nameEn: 'Personal Notes', icon: 'note', color: '#eab308', sortOrder: 10 }
];

export const KB_TEMPLATES = [
  {
    id: 'tpl_problem',
    nameAr: 'قالب توثيق مشكلة',
    nameEn: 'Problem Documentation',
    categoryId: 'cat_solutions',
    infoType: 'problem_doc',
    content: [
      '## عنوان المشكلة',
      '',
      '## وصف المشكلة',
      '',
      '## سبب المشكلة',
      '',
      '## خطوات إعادة إنتاجها',
      '1. ',
      '2. ',
      '',
      '## الحل',
      '',
      '## النتيجة',
      '',
      '## ملاحظات إضافية',
      ''
    ].join('\n')
  },
  {
    id: 'tpl_sop',
    nameAr: 'قالب إجراء تشغيلي',
    nameEn: 'Operational Procedure',
    categoryId: 'cat_sop',
    infoType: 'procedure',
    content: [
      '## اسم الإجراء',
      '',
      '## متى يُستخدم؟',
      '',
      '## خطوات التنفيذ',
      '1. ',
      '2. ',
      '3. ',
      '',
      '## المتطلبات',
      '- ',
      '',
      '## الحالات الاستثنائية',
      ''
    ].join('\n')
  },
  {
    id: 'tpl_company',
    nameAr: 'قالب معلومات شركة',
    nameEn: 'Rental Company Info',
    categoryId: 'cat_companies',
    infoType: 'company',
    content: [
      '## اسم الشركة',
      '',
      '## الفروع',
      '- ',
      '',
      '## الخدمات',
      '- ',
      '',
      '## معلومات التواصل',
      '- الهاتف: ',
      '- البريد / واتساب: ',
      '',
      '## الشروط',
      '',
      '## الملاحظات',
      ''
    ].join('\n')
  },
  {
    id: 'tpl_tech',
    nameAr: 'قالب توثيق تقني / API',
    nameEn: 'Technical / API Spec',
    categoryId: 'cat_api',
    infoType: 'technical',
    content: [
      '## اسم النظام',
      '',
      '## Endpoint',
      '`GET /api/...`',
      '',
      '## طريقة الاتصال',
      '',
      '## المدخلات',
      '```json',
      '{}',
      '```',
      '',
      '## المخرجات',
      '```json',
      '{}',
      '```',
      '',
      '## أمثلة',
      '',
      '## الأخطاء المعروفة',
      ''
    ].join('\n')
  }
];

function mapArticle(r: any) {
  return {
    id: str(r.id),
    title: str(r.title),
    content: String(r.content ?? ''),
    contentFormat: str(r.content_format || 'markdown'),
    categoryId: str(r.category_id),
    infoType: str(r.info_type || 'general'),
    tags: parseArray(r.tags_json).map((x) => str(x)).filter(Boolean),
    attachments: parseArray(r.attachments_json),
    links: parseArray(r.links_json).map((x) => str(x)).filter(Boolean),
    linkedEntityType: str(r.linked_entity_type),
    linkedEntityId: str(r.linked_entity_id),
    linkedReservationNumber: str(r.linked_reservation_number),
    isPinned: Boolean(r.is_pinned),
    isFavorite: Boolean(r.is_favorite),
    isArchived: Boolean(r.is_archived),
    viewCount: Number(r.view_count || 0),
    lastViewedAt: r.last_viewed_at instanceof Date ? r.last_viewed_at.toISOString() : str(r.last_viewed_at),
    version: Math.max(1, Number(r.version || 1)),
    createdById: str(r.created_by_id),
    createdByName: str(r.created_by_name),
    updatedById: str(r.updated_by_id),
    updatedByName: str(r.updated_by_name),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at)
  };
}

export async function ensureDefaultKbCategories(executor: DbExecutor): Promise<void> {
  for (const cat of DEFAULT_KB_CATEGORIES) {
    await executor.query(
      `INSERT INTO kb_categories (id, name_ar, name_en, icon, color, sort_order, is_system, is_archived, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,FALSE,NOW(),NOW())
       ON CONFLICT (id) DO NOTHING`,
      [cat.id, cat.nameAr, cat.nameEn, cat.icon, cat.color, cat.sortOrder]
    ).catch(() => undefined);
  }
}

export async function getKbHubOverview(executor: DbExecutor, session: AuthSession) {
  await ensureDefaultKbCategories(executor);
  const [catsRes, countsRes, pinnedRes, favRes, recentRes, latestRes, draftsRes, legacyRes] = await Promise.all([
    executor.query<any>(
      `SELECT c.*, COUNT(a.id) FILTER (WHERE a.is_archived = FALSE)::int AS article_count
       FROM kb_categories c
       LEFT JOIN kb_articles a ON a.category_id = c.id
       WHERE c.is_archived = FALSE
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.name_ar ASC`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE is_archived = FALSE)::int AS active_cnt,
         COUNT(*) FILTER (WHERE is_archived = TRUE)::int AS archived_cnt,
         COUNT(*) FILTER (WHERE is_pinned = TRUE AND is_archived = FALSE)::int AS pinned_cnt,
         COUNT(*) FILTER (WHERE is_favorite = TRUE AND is_archived = FALSE)::int AS fav_cnt
       FROM kb_articles`
    ).catch(() => ({ rows: [{}] })),
    executor.query<any>(
      `SELECT * FROM kb_articles WHERE is_archived = FALSE AND is_pinned = TRUE ORDER BY updated_at DESC LIMIT 8`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT * FROM kb_articles WHERE is_archived = FALSE AND is_favorite = TRUE ORDER BY updated_at DESC LIMIT 8`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT * FROM kb_articles WHERE is_archived = FALSE AND last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC LIMIT 8`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT * FROM kb_articles WHERE is_archived = FALSE ORDER BY updated_at DESC LIMIT 12`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT COUNT(*)::int AS cnt FROM workspace_drafts WHERE user_id = $1 AND status = 'draft' AND draft_type = 'knowledge'`,
      [session.user.id]
    ).catch(() => ({ rows: [{ cnt: 0 }] })),
    executor.query<any>(
      `SELECT
         (SELECT COUNT(*)::int FROM kb_companies WHERE deleted_at IS NULL) AS companies_cnt,
         (SELECT COUNT(*)::int FROM kb_policies WHERE deleted_at IS NULL) AS policies_cnt,
         (SELECT COUNT(*)::int FROM kb_faqs WHERE deleted_at IS NULL) AS faqs_cnt,
         (SELECT COUNT(*)::int FROM kb_quick_replies WHERE deleted_at IS NULL) AS replies_cnt`
    ).catch(() => ({ rows: [{}] }))
  ]);

  const tagsFreq: Record<string, number> = {};
  for (const r of latestRes.rows || []) {
    for (const t of parseArray(r.tags_json)) {
      const k = str(t);
      if (k) tagsFreq[k] = (tagsFreq[k] || 0) + 1;
    }
  }
  const topTags = Object.entries(tagsFreq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([tag, count]) => ({ tag, count }));

  const c = countsRes.rows?.[0] || {};
  const leg = legacyRes.rows?.[0] || {};
  return {
    categories: (catsRes.rows || []).map((r: any) => ({
      id: str(r.id),
      nameAr: str(r.name_ar),
      nameEn: str(r.name_en),
      icon: str(r.icon),
      color: str(r.color),
      sortOrder: Number(r.sort_order || 0),
      isSystem: Boolean(r.is_system),
      articleCount: Number(r.article_count || 0)
    })),
    counts: {
      active: Number(c.active_cnt || 0),
      archived: Number(c.archived_cnt || 0),
      pinned: Number(c.pinned_cnt || 0),
      favorites: Number(c.fav_cnt || 0),
      knowledgeDrafts: Number(draftsRes.rows?.[0]?.cnt || 0),
      legacyCompanies: Number(leg.companies_cnt || 0),
      legacyPolicies: Number(leg.policies_cnt || 0),
      legacyFaqs: Number(leg.faqs_cnt || 0),
      legacyReplies: Number(leg.replies_cnt || 0)
    },
    pinned: (pinnedRes.rows || []).map(mapArticle),
    favorites: (favRes.rows || []).map(mapArticle),
    recentlyViewed: (recentRes.rows || []).map(mapArticle),
    latest: (latestRes.rows || []).map(mapArticle),
    topTags,
    templates: KB_TEMPLATES
  };
}

export async function saveKbCategory(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const nameAr = str(payload.nameAr || payload.name);
  if (!nameAr) throw new Error('VALIDATION_ERROR: اسم التصنيف مطلوب.');
  const id = str(payload.id) || genId('KBC');
  const nameEn = str(payload.nameEn);
  const color = /^#[0-9a-fA-F]{3,8}$/.test(str(payload.color)) ? str(payload.color) : '#9e2a47';
  const sortOrder = Math.max(0, Math.floor(Number(payload.sortOrder || 20)));
  await executor.query(
    `INSERT INTO kb_categories (id, name_ar, name_en, icon, color, sort_order, is_system, is_archived, created_at, updated_at)
     VALUES ($1,$2,$3,'file',$4,$5,FALSE,FALSE,NOW(),NOW())
     ON CONFLICT (id) DO UPDATE SET
       name_ar = EXCLUDED.name_ar,
       name_en = EXCLUDED.name_en,
       color = EXCLUDED.color,
       sort_order = EXCLUDED.sort_order,
       updated_at = NOW()`,
    [id, nameAr, nameEn, color, sortOrder]
  );
  return { id, nameAr, nameEn, color, sortOrder };
}

export async function deleteKbCategory(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف التصنيف مطلوب.');
  const cur = await executor.query<any>(`SELECT is_system FROM kb_categories WHERE id = $1 LIMIT 1`, [id]);
  if (!cur.rows?.[0]) throw new Error('NOT_FOUND: التصنيف غير موجود.');
  if (cur.rows[0].is_system) {
    await executor.query(`UPDATE kb_categories SET is_archived = TRUE, updated_at = NOW() WHERE id = $1`, [id]);
    return { archived: true, id };
  }
  await executor.query(`UPDATE kb_articles SET category_id = 'cat_general' WHERE category_id = $1`, [id]);
  await executor.query(`DELETE FROM kb_categories WHERE id = $1`, [id]);
  return { deleted: true, id };
}

export async function getKbArticles(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const params: any[] = [];
  const clauses: string[] = [];

  if (payload.archived === true) {
    clauses.push('is_archived = TRUE');
  } else if (payload.archived !== 'all') {
    clauses.push('is_archived = FALSE');
  }
  if (payload.categoryId && str(payload.categoryId) !== 'all') {
    params.push(str(payload.categoryId));
    clauses.push(`category_id = $${params.length}`);
  }
  if (payload.pinnedOnly) {
    clauses.push('is_pinned = TRUE');
  }
  if (payload.favoritesOnly) {
    clauses.push('is_favorite = TRUE');
  }
  if (payload.linkedReservationNumber) {
    params.push(str(payload.linkedReservationNumber));
    clauses.push(`linked_reservation_number = $${params.length}`);
  }
  if (payload.tag) {
    params.push(JSON.stringify([str(payload.tag)]));
    clauses.push(`tags_json @> $${params.length}::jsonb`);
  }
  const search = str(payload.search);
  if (search) {
    params.push(`%${search}%`);
    const sp = `$${params.length}`;
    clauses.push(`(title ILIKE ${sp} OR content ILIKE ${sp} OR tags_json::text ILIKE ${sp} OR linked_reservation_number ILIKE ${sp})`);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await executor.query<any>(
    `SELECT * FROM kb_articles ${whereSql} ORDER BY is_pinned DESC, updated_at DESC LIMIT 150`,
    params
  );
  return { items: (res.rows || []).map(mapArticle) };
}

export async function getKbArticleDetails(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المعلومة مطلوب.');
  const res = await executor.query<any>(
    `UPDATE kb_articles SET view_count = view_count + 1, last_viewed_at = NOW() WHERE id = $1 RETURNING *`,
    [id]
  );
  if (!res.rows?.[0]) throw new Error('NOT_FOUND: المعلومة غير موجودة.');
  const revs = await executor.query<any>(
    `SELECT id, article_id, version, title, content, tags_json, edited_by_name, created_at
     FROM kb_article_revisions
     WHERE article_id = $1
     ORDER BY version DESC
     LIMIT 20`,
    [id]
  ).catch(() => ({ rows: [] }));
  return {
    article: mapArticle(res.rows[0]),
    revisions: (revs.rows || []).map((rv: any) => ({
      id: str(rv.id),
      version: Number(rv.version || 1),
      title: str(rv.title),
      content: String(rv.content ?? ''),
      tags: parseArray(rv.tags_json),
      editedByName: str(rv.edited_by_name),
      createdAt: rv.created_at instanceof Date ? rv.created_at.toISOString() : str(rv.created_at)
    }))
  };
}

export async function saveKbArticle(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  await ensureDefaultKbCategories(executor);
  const id = str(payload.id);
  const title = str(payload.title);
  if (!title) throw new Error('VALIDATION_ERROR: عنوان المعلومة مطلوب.');
  const content = String(payload.content ?? '');
  const categoryId = str(payload.categoryId || 'cat_general');
  const infoType = str(payload.infoType || 'general');
  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((x: unknown) => str(x)).filter(Boolean).slice(0, 20)
    : str(payload.tags).split(/[,،]/).map((x) => x.trim()).filter(Boolean).slice(0, 20);
  const attachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 20) : [];
  const links = Array.isArray(payload.links)
    ? payload.links.map((x: unknown) => str(x)).filter(Boolean).slice(0, 20)
    : str(payload.links).split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).slice(0, 20);
  const linkedEntityType = str(payload.linkedEntityType);
  const linkedEntityId = str(payload.linkedEntityId);
  const linkedReservationNumber = str(payload.linkedReservationNumber);

  if (!id) {
    const newId = genId('KBA');
    const ins = await executor.query<any>(
      `INSERT INTO kb_articles (
         id, title, content, content_format, category_id, info_type,
         tags_json, attachments_json, links_json,
         linked_entity_type, linked_entity_id, linked_reservation_number,
         is_pinned, is_favorite, is_archived, version,
         created_by_id, created_by_name, updated_by_id, updated_by_name,
         created_at, updated_at
       ) VALUES ($1,$2,$3,'markdown',$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,FALSE,1,$14,$15,$14,$15,NOW(),NOW())
       RETURNING *`,
      [
        newId, title, content, categoryId, infoType,
        JSON.stringify(tags), JSON.stringify(attachments), JSON.stringify(links),
        linkedEntityType, linkedEntityId, linkedReservationNumber,
        Boolean(payload.isPinned), Boolean(payload.isFavorite),
        session.user.id, session.user.name
      ]
    );
    return { article: mapArticle(ins.rows[0]) };
  }

  return executor.withTransaction(async (tx) => {
    const curRes = await tx.query<any>(`SELECT * FROM kb_articles WHERE id = $1 FOR UPDATE`, [id]);
    const cur = curRes.rows?.[0];
    if (!cur) throw new Error('NOT_FOUND: المعلومة غير موجودة.');

    await tx.query(
      `INSERT INTO kb_article_revisions (id, article_id, version, title, content, tags_json, edited_by_id, edited_by_name, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,NOW())`,
      [
        genId('KBR'), id, Number(cur.version || 1), str(cur.title), String(cur.content ?? ''),
        JSON.stringify(parseArray(cur.tags_json)), session.user.id, session.user.name
      ]
    );

    const upd = await tx.query<any>(
      `UPDATE kb_articles SET
         title = $2,
         content = $3,
         category_id = $4,
         info_type = $5,
         tags_json = $6::jsonb,
         attachments_json = $7::jsonb,
         links_json = $8::jsonb,
         linked_entity_type = $9,
         linked_entity_id = $10,
         linked_reservation_number = $11,
         version = version + 1,
         updated_by_id = $12,
         updated_by_name = $13,
         updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        id, title, content, categoryId, infoType,
        JSON.stringify(tags), JSON.stringify(attachments), JSON.stringify(links),
        linkedEntityType, linkedEntityId, linkedReservationNumber,
        session.user.id, session.user.name
      ]
    );
    return { article: mapArticle(upd.rows[0]) };
  });
}

export async function toggleKbArticleFlag(
  executor: DbExecutor,
  _session: AuthSession,
  payload: Record<string, any> = {},
  field: 'is_pinned' | 'is_favorite' | 'is_archived'
) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المعلومة مطلوب.');
  const upd = await executor.query<any>(
    `UPDATE kb_articles SET ${field} = NOT ${field}, updated_at = NOW() WHERE id = $1 RETURNING *`,
    [id]
  );
  if (!upd.rows?.[0]) throw new Error('NOT_FOUND: المعلومة غير موجودة.');
  return { article: mapArticle(upd.rows[0]) };
}

export async function deleteKbArticle(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المعلومة مطلوب.');
  await executor.query(`DELETE FROM kb_articles WHERE id = $1`, [id]);
  return { deleted: true, id };
}

function tokenizeForSimilarity(text: string): Set<string> {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^\u0600-\u06FFa-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
  );
}

export function computeTitleSimilarity(a: string, b: string): number {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersect = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersect += 1;
  }
  const union = setA.size + setB.size - intersect;
  return union > 0 ? intersect / union : 0;
}

export async function getKbDuplicates(executor: DbExecutor, _session: AuthSession) {
  const res = await executor.query<any>(
    `SELECT id, title, category_id, updated_at FROM kb_articles WHERE is_archived = FALSE ORDER BY updated_at DESC LIMIT 200`
  ).catch(() => ({ rows: [] }));
  const rows = res.rows || [];
  const pairs: Array<{ a: { id: string; title: string }; b: { id: string; title: string }; similarity: number }> = [];
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const sim = computeTitleSimilarity(str(rows[i].title), str(rows[j].title));
      if (sim >= 0.55) {
        pairs.push({
          a: { id: str(rows[i].id), title: str(rows[i].title) },
          b: { id: str(rows[j].id), title: str(rows[j].title) },
          similarity: Math.round(sim * 100)
        });
      }
      if (pairs.length >= 25) break;
    }
    if (pairs.length >= 25) break;
  }
  pairs.sort((x, y) => y.similarity - x.similarity);
  return { duplicates: pairs };
}

export async function unifiedKbSearch(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const q = str(payload.query || payload.q || payload.search);
  if (!q) return { query: '', total: 0, results: [] };
  const like = `%${q}%`;
  const qLower = q.toLowerCase();

  const [articlesRes, faqsRes, policiesRes, repliesRes, companiesRes] = await Promise.all([
    executor.query<any>(
      `SELECT id, title, content, category_id, tags_json, is_pinned, updated_at
       FROM kb_articles
       WHERE is_archived = FALSE AND (title ILIKE $1 OR content ILIKE $1 OR tags_json::text ILIKE $1)
       ORDER BY is_pinned DESC, updated_at DESC LIMIT 20`,
      [like]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, question, answer_text, category, updated_at
       FROM kb_faqs
       WHERE deleted_at IS NULL AND (question ILIKE $1 OR answer_text ILIKE $1 OR category ILIKE $1)
       ORDER BY updated_at DESC LIMIT 12`,
      [like]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, title, description_text, category, updated_at
       FROM kb_policies
       WHERE deleted_at IS NULL AND (title ILIKE $1 OR description_text ILIKE $1 OR category ILIKE $1)
       ORDER BY updated_at DESC LIMIT 12`,
      [like]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, title, message_text, category, updated_at
       FROM kb_quick_replies
       WHERE deleted_at IS NULL AND (title ILIKE $1 OR message_text ILIKE $1)
       ORDER BY updated_at DESC LIMIT 10`,
      [like]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, name, short_description, internal_notes, updated_at
       FROM kb_companies
       WHERE deleted_at IS NULL AND (name ILIKE $1 OR COALESCE(short_description, '') ILIKE $1 OR COALESCE(internal_notes, '') ILIKE $1)
       LIMIT 10`,
      [like]
    ).catch(() => ({ rows: [] }))
  ]);

  const score = (title: string, body: string, isPinned = false) => {
    let s = isPinned ? 15 : 0;
    const tl = title.toLowerCase();
    const bl = body.toLowerCase();
    if (tl === qLower) s += 100;
    else if (tl.startsWith(qLower)) s += 60;
    else if (tl.includes(qLower)) s += 35;
    if (bl.includes(qLower)) s += 12;
    return s;
  };

  const results: Array<{
    source: 'article' | 'faq' | 'policy' | 'quick_reply' | 'company';
    id: string;
    title: string;
    snippet: string;
    category: string;
    relevance: number;
    updatedAt: string;
  }> = [];

  for (const r of articlesRes.rows || []) {
    const t = str(r.title);
    const b = String(r.content ?? '');
    results.push({ source: 'article', id: str(r.id), title: t, snippet: b.slice(0, 220), category: str(r.category_id), relevance: score(t, b, Boolean(r.is_pinned)) + 5, updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at) });
  }
  for (const r of faqsRes.rows || []) {
    const t = str(r.question);
    const b = str(r.answer_text);
    results.push({ source: 'faq', id: str(r.id), title: t, snippet: b.slice(0, 220), category: str(r.category), relevance: score(t, b), updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at) });
  }
  for (const r of policiesRes.rows || []) {
    const t = str(r.title);
    const b = str(r.description_text);
    results.push({ source: 'policy', id: str(r.id), title: t, snippet: b.slice(0, 220), category: str(r.category), relevance: score(t, b), updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at) });
  }
  for (const r of repliesRes.rows || []) {
    const t = str(r.title);
    const b = str(r.message_text);
    results.push({ source: 'quick_reply', id: str(r.id), title: t, snippet: b.slice(0, 220), category: str(r.category), relevance: score(t, b), updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at) });
  }
  for (const r of companiesRes.rows || []) {
    const t = str(r.name);
    const b = str(r.short_description || r.internal_notes);
    results.push({ source: 'company', id: str(r.id), title: t, snippet: b.slice(0, 220), category: 'cat_companies', relevance: score(t, b), updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at) });
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return { query: q, total: results.length, results: results.slice(0, 40) };
}
