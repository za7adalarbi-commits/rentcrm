import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import { crmCore } from './auth.js';
import type { DbExecutor } from './db.js';
import { resolveServerConfig } from './serverConfig.js';

const AI_MODEL = 'gemini-helium';

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export interface AiPendingAction {
  id: string;
  type: 'create_follow_up' | 'create_kb_note' | 'create_draft';
  label: string;
  payload: Record<string, any>;
}

export interface AiGroundedContext {
  generatedAt: string;
  lastSyncAt: string;
  syncStatus: string;
  userName: string;
  userRole: string;
  counts: {
    totalReservations: number;
    activeReservations: number;
    createdReservations: number;
    overdueReservations: number;
    expiringToday: number;
    expiring24h: number;
    openFollowUps: number;
    openProblems: number;
  };
  overdueSample: Array<{
    reservationNumber: string;
    customerName: string;
    companyName: string;
    endDate: string;
    endTime: string;
    status: string;
    overdueLabel: string;
  }>;
  expiringSoonSample: Array<{
    reservationNumber: string;
    customerName: string;
    companyName: string;
    endDate: string;
    endTime: string;
    status: string;
  }>;
  openProblemsSample: Array<{
    problemNumber: string;
    reservationNumber: string;
    customerName: string;
    priority: string;
    status: string;
    description: string;
  }>;
  openFollowUpsSample: Array<{
    id: string;
    reservationNumber: string;
    customerName: string;
    status: string;
    date: string;
    notes: string;
  }>;
  kbMatches: Array<{
    source: string;
    title: string;
    summary: string;
  }>;
  recentActivity: Array<{
    action: string;
    entity: string;
    details: string;
    at: string;
  }>;
}

export function getAiStatus() {
  const configured = Boolean(str(process.env.GEMINI_API_KEY));
  return {
    configured,
    model: AI_MODEL,
    provider: 'google-gemini-server',
    capabilities: [
      'analysis',
      'overdue_detection',
      'daily_priorities',
      'kb_search',
      'follow_up_proposal',
      'activity_summary'
    ]
  };
}

function getSharedGeminiClient(): GoogleGenAI | null {
  const apiKey = str(process.env.GEMINI_API_KEY);
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
  });
}

function extractBookingNumberFromPrompt(prompt: string): string {
  const clean = String(prompt || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const m = clean.match(/(?:رقم|حجز|#|booking|res(?:ervation)?)\s*#?\s*([A-Za-z0-9-]{3,20})/i);
  return m ? m[1].trim() : '';
}

export function detectPendingActionProposal(prompt: string): AiPendingAction | null {
  const p = String(prompt || '').trim();
  const wantsFollowUp = /(أنشئ|انشئ|أضف|اضف|افتح|سجل)\s+(?:لي\s+)?متابعة|create\s+follow[- ]?up/i.test(p);
  if (wantsFollowUp) {
    const resNum = extractBookingNumberFromPrompt(p);
    if (resNum) {
      return {
        id: genId('ACT'),
        type: 'create_follow_up',
        label: `إنشاء متابعة جديدة للحجز رقم ${resNum}`,
        payload: {
          reservationNumber: resNum,
          notes: p,
          status: 'قيد المتابعة'
        }
      };
    }
  }
  const wantsDraft = /(مسودة|draft)/i.test(p) && /(أنشئ|انشئ|أضف|اضف|حول|حوّل|احفظ|اكتب|create|save)/i.test(p);
  if (wantsDraft && p.length > 6) {
    return {
      id: genId('ACT'),
      type: 'create_draft',
      label: 'حفظ كمسودة جديدة في قسم مسوداتي',
      payload: {
        draftType: /(معرفة|توثيق|knowledge)/i.test(p) ? 'knowledge' : (/(مشكلة|problem)/i.test(p) ? 'problem_doc' : 'note'),
        title: p.slice(0, 70),
        content: p
      }
    };
  }
  const wantsNote = /(أنشئ|انشئ|أضف|اضف|احفظ|سجل)\s+(?:لي\s+)?(?:ملاحظة|معلومة)/i.test(p);
  if (wantsNote && p.length > 10) {
    return {
      id: genId('ACT'),
      type: 'create_kb_note',
      label: 'حفظ ملاحظة جديدة في مركز المعرفة',
      payload: {
        title: p.slice(0, 60),
        content: p
      }
    };
  }
  return null;
}

export async function buildGroundedOperationalContext(
  executor: DbExecutor,
  session: AuthSession,
  userPrompt: string
): Promise<AiGroundedContext> {
  const nowMs = Date.now();
  const todayYmd = new Date(nowMs + 3 * 3600000).toISOString().slice(0, 10);
  const tomorrowYmd = new Date(nowMs + 27 * 3600000).toISOString().slice(0, 10);
  const canViewAll = session.user.role === 'developer' || session.user.role === 'general_manager' || session.user.role === 'manager' || session.user.role === 'supervisor';

  const resScopeSql = canViewAll ? 'WHERE r.deleted_at IS NULL' : `WHERE r.deleted_at IS NULL AND r.assigned_employee_ids @> $1::jsonb`;
  const resScopeParams = canViewAll ? [] : [JSON.stringify([session.user.id])];

  const [resRows, extRows, fuRows, prbRows, syncRes, actRes, serverCfg] = await Promise.all([
    executor.query<any>(
      `SELECT id, reservation_number, customer_name, company_name, start_date, end_date, end_time,
              extended_until_date, extended_until_time, internal_status, original_status_ar,
              original_status_code, created_workflow_state, assigned_employee_ids
       FROM reservations r
       ${resScopeSql}
       ORDER BY r.updated_at DESC
       LIMIT 600`,
      resScopeParams
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT reservation_id, end_date, end_time, status_code, payment_status, is_accepted_and_paid
       FROM extensions
       WHERE is_accepted_and_paid = TRUE`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, reservation_number, customer_name, status, follow_up_date, notes, employee_id
       FROM follow_ups
       ${canViewAll ? '' : 'WHERE employee_id = $1'}
       ORDER BY updated_at DESC
       LIMIT 40`,
      canViewAll ? [] : [session.user.id]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT problem_number, reservation_number, customer_name, priority, status, description
       FROM problems
       WHERE deleted_at IS NULL AND COALESCE(status, '') NOT IN ('مغلقة', 'تم الحل', 'closed', 'resolved')
       ORDER BY created_at DESC
       LIMIT 30`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT status, last_success_at, last_run_at, last_error, canonical_status FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT action_type, entity_type, details, created_at FROM activity_log ORDER BY created_at DESC LIMIT 15`
    ).catch(() => ({ rows: [] })),
    resolveServerConfig(executor).catch(() => ({ rgToken: '' } as any))
  ]);

  const extByResId: Record<string, any[]> = {};
  for (const ex of extRows.rows || []) {
    const rid = str(ex.reservation_id);
    if (!rid) continue;
    if (!extByResId[rid]) extByResId[rid] = [];
    extByResId[rid].push({
      reservationId: rid,
      endDate: str(ex.end_date),
      endTime: str(ex.end_time),
      statusCode: str(ex.status_code),
      paymentStatus: str(ex.payment_status),
      isAcceptedAndPaid: Boolean(ex.is_accepted_and_paid)
    });
  }

  const rows = resRows.rows || [];
  let activeCount = 0;
  let createdCount = 0;
  let expiringToday = 0;
  let expiring24h = 0;
  const overdueSample: AiGroundedContext['overdueSample'] = [];
  const expiringSoonSample: AiGroundedContext['expiringSoonSample'] = [];

  for (const r of rows) {
    const mapped = {
      id: r.id,
      reservationNumber: r.reservation_number,
      customerName: r.customer_name,
      companyName: r.company_name,
      startDate: r.start_date,
      endDate: r.end_date,
      endTime: r.end_time,
      extendedUntilDate: r.extended_until_date,
      extendedUntilTime: r.extended_until_time,
      internalStatus: r.internal_status,
      originalStatusAr: r.original_status_ar,
      originalStatusCode: r.original_status_code,
      isAcceptedAndPaid: (extByResId[str(r.id)] || []).length > 0
    };
    const isInactive = typeof crmCore.isInactiveReservation === 'function' && crmCore.isInactiveReservation(mapped);
    if (r.created_workflow_state === 'created' || r.created_workflow_state === 'claimed') {
      createdCount += 1;
    } else if (!isInactive) {
      activeCount += 1;
    }

    const effDate = str(r.extended_until_date || r.end_date).slice(0, 10);
    if (!isInactive && effDate === todayYmd) {
      expiringToday += 1;
      expiring24h += 1;
      if (expiringSoonSample.length < 10) {
        expiringSoonSample.push({
          reservationNumber: str(r.reservation_number),
          customerName: str(r.customer_name),
          companyName: str(r.company_name),
          endDate: effDate,
          endTime: str(r.extended_until_time || r.end_time),
          status: str(r.internal_status || r.original_status_ar)
        });
      }
    } else if (!isInactive && effDate === tomorrowYmd) {
      expiring24h += 1;
      if (expiringSoonSample.length < 10) {
        expiringSoonSample.push({
          reservationNumber: str(r.reservation_number),
          customerName: str(r.customer_name),
          companyName: str(r.company_name),
          endDate: effDate,
          endTime: str(r.extended_until_time || r.end_time),
          status: str(r.internal_status || r.original_status_ar)
        });
      }
    }

    if (typeof crmCore.isReservationOverdueUnpaid === 'function') {
      const ov = crmCore.isReservationOverdueUnpaid(mapped, extByResId[str(r.id)] || [], nowMs);
      if (ov && ov.isOverdueUnpaid) {
        if (overdueSample.length < 15) {
          overdueSample.push({
            reservationNumber: str(r.reservation_number),
            customerName: str(r.customer_name),
            companyName: str(r.company_name),
            endDate: ov.effectiveEndDate || effDate,
            endTime: ov.effectiveEndTime || str(r.end_time),
            status: str(r.internal_status || r.original_status_ar),
            overdueLabel: ov.labelAr
          });
        }
      }
    }
  }

  const overdueCount = rows.filter((r: any) => {
    if (typeof crmCore.isReservationOverdueUnpaid !== 'function') return false;
    return crmCore.isReservationOverdueUnpaid({
      id: r.id,
      reservationNumber: r.reservation_number,
      endDate: r.end_date,
      endTime: r.end_time,
      extendedUntilDate: r.extended_until_date,
      extendedUntilTime: r.extended_until_time,
      internalStatus: r.internal_status,
      originalStatusAr: r.original_status_ar,
      originalStatusCode: r.original_status_code,
      isAcceptedAndPaid: (extByResId[str(r.id)] || []).length > 0
    }, extByResId[str(r.id)] || [], nowMs).isOverdueUnpaid;
  }).length;

  const kbMatches: AiGroundedContext['kbMatches'] = [];
  const searchTerms = str(userPrompt).split(/\s+/).filter((w) => w.length >= 3).slice(0, 3);
  if (searchTerms.length > 0) {
    const qLike = `%${searchTerms[0]}%`;
    const [artRes, faqRes, polRes] = await Promise.all([
      executor.query<any>(
        `SELECT title, content FROM kb_articles WHERE is_archived = FALSE AND (title ILIKE $1 OR content ILIKE $1) LIMIT 4`,
        [qLike]
      ).catch(() => ({ rows: [] })),
      executor.query<any>(
        `SELECT question, answer_text FROM kb_faqs WHERE deleted_at IS NULL AND (question ILIKE $1 OR answer_text ILIKE $1) LIMIT 4`,
        [qLike]
      ).catch(() => ({ rows: [] })),
      executor.query<any>(
        `SELECT title, description_text FROM kb_policies WHERE deleted_at IS NULL AND (title ILIKE $1 OR description_text ILIKE $1) LIMIT 4`,
        [qLike]
      ).catch(() => ({ rows: [] }))
    ]);
    for (const a of artRes.rows || []) {
      kbMatches.push({ source: 'Article', title: str(a.title), summary: str(a.content).slice(0, 220) });
    }
    for (const f of faqRes.rows || []) {
      kbMatches.push({ source: 'FAQ', title: str(f.question), summary: str(f.answer_text).slice(0, 220) });
    }
    for (const p of polRes.rows || []) {
      kbMatches.push({ source: 'Policy', title: str(p.title), summary: str(p.description_text).slice(0, 220) });
    }
  }

  const openFu = (fuRows.rows || []).filter((f: any) => !['مكتملة', 'مغلقة', 'completed', 'closed'].includes(str(f.status).toLowerCase()));
  const syncRow = syncRes.rows?.[0] || {};
  const rawLastSync = syncRow.last_success_at || syncRow.last_run_at;
  const lastSyncIso = rawLastSync instanceof Date
    ? rawLastSync.toISOString()
    : str(rawLastSync);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    lastSyncAt: lastSyncIso || 'لم يتم تنفيذ مزامنة بعد',
    syncStatus: str(syncRow.canonical_status || syncRow.status || (serverCfg?.rgToken ? 'جاهز' : 'بانتظار ضبط التوكن')),
    userName: session.user.name,
    userRole: session.user.role,
    counts: {
      totalReservations: rows.length,
      activeReservations: activeCount,
      createdReservations: createdCount,
      overdueReservations: overdueCount,
      expiringToday,
      expiring24h,
      openFollowUps: openFu.length,
      openProblems: (prbRows.rows || []).length
    },
    overdueSample,
    expiringSoonSample,
    openProblemsSample: (prbRows.rows || []).slice(0, 10).map((p: any) => ({
      problemNumber: str(p.problem_number),
      reservationNumber: str(p.reservation_number),
      customerName: str(p.customer_name),
      priority: str(p.priority),
      status: str(p.status),
      description: str(p.description).slice(0, 160)
    })),
    openFollowUpsSample: openFu.slice(0, 10).map((f: any) => ({
      id: str(f.id),
      reservationNumber: str(f.reservation_number),
      customerName: str(f.customer_name),
      status: str(f.status),
      date: str(f.follow_up_date),
      notes: str(f.notes).slice(0, 140)
    })),
    kbMatches,
    recentActivity: (actRes.rows || []).slice(0, 8).map((a: any) => ({
      action: str(a.action_type),
      entity: str(a.entity_type),
      details: str(a.details).slice(0, 120),
      at: a.created_at instanceof Date ? a.created_at.toISOString() : str(a.created_at)
    }))
  };
}

export async function runAiChat(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  const prompt = str(payload.message || payload.prompt);
  if (!prompt) {
    throw new Error('VALIDATION_ERROR: يرجى كتابة رسالتك للمساعد الذكي.');
  }
  const lang = str(payload.lang) === 'en' ? 'en' : 'ar';
  const ai = getSharedGeminiClient();
  if (!ai) {
    throw new Error(
      lang === 'en'
        ? 'AI_NOT_CONFIGURED: Gemini API key is not configured in server secrets yet.'
        : 'AI_NOT_CONFIGURED: مفتاح المساعد الذكي غير مضبوط حالياً في إعدادات الأسرار على الخادم (Settings > Secrets).'
    );
  }

  let conversationId = str(payload.conversationId);
  if (conversationId) {
    const owned = await executor.query<any>(
      `SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [conversationId, session.user.id]
    ).catch(() => ({ rows: [] }));
    if (!owned.rows?.[0]) conversationId = '';
  }
  if (!conversationId) {
    conversationId = genId('AIC');
    const title = prompt.slice(0, 60);
    await executor.query(
      `INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES ($1, $2, $3, NOW(), NOW())`,
      [conversationId, session.user.id, title]
    ).catch(() => undefined);
  }

  const userMsgId = genId('AIM');
  await executor.query(
    `INSERT INTO ai_messages (id, conversation_id, user_id, role, content, meta_json, created_at)
     VALUES ($1, $2, $3, 'user', $4, '{}'::jsonb, NOW())`,
    [userMsgId, conversationId, session.user.id, prompt]
  ).catch(() => undefined);

  const context = await buildGroundedOperationalContext(executor, session, prompt);
  const pendingAction = detectPendingActionProposal(prompt);

  const systemInstruction = [
    lang === 'en'
      ? 'You are ZEYAD AI Personal Operations Assistant for a Rental Gate reservation operations workspace.'
      : 'أنت المساعد الشخصي الذكي لنظام ZEYAD Personal Operations Center الخاص بإدارة حجوزات Rental Gate والمتابعات اليومية.',
    'قواعد إلزامية:',
    '- اعتمد فقط على البيانات الفعلية المرفقة في JSON أدناه ولا تخترع أي أرقام أو أسماء أو حجوزات غير موجودة.',
    '- اذكر دائماً رقم الحجز عند الإجابة عن أي حجز.',
    '- وضح وقت آخر تحديث/مزامنة للبيانات عند عرض الإحصائيات.',
    '- إذا لم تكن البيانات كافية للإجابة، قل ذلك بوضوح واقترح الخطوة العملية.',
    pendingAction ? '- يوجد إجراء مقترح يحتاج تأكيد المستخدم قبل التنفيذ؛ أخبر المستخدم أنه جاهز للتأكيد عبر بطاقة الإجراء أدناه وأنه لن يُنفّذ تلقائياً.' : '',
    '- أجب بإيجاز وتنظيم واضح بالعربية (أو الإنجليزية إذا سُئلت بالإنجليزية).'
  ].filter(Boolean).join('\n');

  const inputPayload = `السؤال الحالي: ${prompt}\n\nالبيانات الحية الموثقة من قاعدة البيانات (تاريخ الاستخراج: ${context.generatedAt}):\n${JSON.stringify(context)}`;

  const interaction = await ai.interactions.create({
    model: AI_MODEL,
    system_instruction: systemInstruction,
    input: inputPayload,
    generation_config: { thinking_level: 'low' },
    store: false
  });

  const replyText = str(interaction.output_text) || (
    lang === 'en'
      ? 'I could not generate a response from the current data snapshot.'
      : 'تعذر توليد رد من البيانات الحالية. حاول إعادة صياغة السؤال.'
  );

  const assistantMsgId = genId('AIM');
  const metaJson = {
    model: AI_MODEL,
    generatedAt: context.generatedAt,
    lastSyncAt: context.lastSyncAt,
    pendingAction: pendingAction || null,
    counts: context.counts
  };
  await executor.query(
    `INSERT INTO ai_messages (id, conversation_id, user_id, role, content, meta_json, created_at)
     VALUES ($1, $2, $3, 'assistant', $4, $5::jsonb, NOW())`,
    [assistantMsgId, conversationId, session.user.id, replyText, JSON.stringify(metaJson)]
  ).catch(() => undefined);
  await executor.query(
    `UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1 AND user_id = $2`,
    [conversationId, session.user.id]
  ).catch(() => undefined);

  return {
    conversationId,
    messageId: assistantMsgId,
    reply: replyText,
    pendingAction,
    contextSummary: {
      generatedAt: context.generatedAt,
      lastSyncAt: context.lastSyncAt,
      counts: context.counts
    }
  };
}

export async function getAiConversations(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const search = str(payload.search);
  const res = search
    ? await executor.query<any>(
        `SELECT DISTINCT c.id, c.title, c.created_at, c.updated_at
         FROM ai_conversations c
         LEFT JOIN ai_messages m ON m.conversation_id = c.id
         WHERE c.user_id = $1 AND (c.title ILIKE $2 OR m.content ILIKE $2)
         ORDER BY c.updated_at DESC
         LIMIT 50`,
        [session.user.id, `%${search}%`]
      ).catch(() => ({ rows: [] }))
    : await executor.query<any>(
        `SELECT id, title, created_at, updated_at
         FROM ai_conversations
         WHERE user_id = $1
         ORDER BY updated_at DESC
         LIMIT 50`,
        [session.user.id]
      ).catch(() => ({ rows: [] }));

  return {
    items: (res.rows || []).map((r: any) => ({
      id: str(r.id),
      title: str(r.title),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at)
    }))
  };
}

export async function getAiConversationMessages(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const convId = str(payload.conversationId);
  if (!convId) return { items: [] };
  const res = await executor.query<any>(
    `SELECT id, conversation_id, role, content, meta_json, created_at
     FROM ai_messages
     WHERE conversation_id = $1 AND user_id = $2
     ORDER BY created_at ASC`,
    [convId, session.user.id]
  ).catch(() => ({ rows: [] }));
  return {
    items: (res.rows || []).map((r: any) => ({
      id: str(r.id),
      conversationId: str(r.conversation_id),
      role: str(r.role),
      content: str(r.content),
      meta: r.meta_json || {},
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at)
    }))
  };
}

export async function deleteAiConversation(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const convId = str(payload.conversationId);
  if (!convId) throw new Error('VALIDATION_ERROR: معرف المحادثة مطلوب.');
  await executor.query(`DELETE FROM ai_conversations WHERE id = $1 AND user_id = $2`, [convId, session.user.id]);
  return { deleted: true, conversationId: convId };
}

export async function confirmAiAction(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const actionType = str(payload.type);
  const actionPayload = (payload.payload && typeof payload.payload === 'object') ? payload.payload : {};

  if (actionType === 'create_follow_up') {
    const resNum = str(actionPayload.reservationNumber);
    if (!resNum) throw new Error('VALIDATION_ERROR: رقم الحجز مطلوب.');
    const found = await executor.query<any>(
      `SELECT id, reservation_number, customer_name FROM reservations
       WHERE deleted_at IS NULL AND (reservation_number = $1 OR source_reservation_id = $1 OR reference_number = $1)
       LIMIT 1`,
      [resNum]
    );
    const resRow = found.rows?.[0];
    if (!resRow) throw new Error(`NOT_FOUND: لم يتم العثور على حجز برقم ${resNum}.`);
    const fuId = genId('FU');
    const todayYmd = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
    await executor.query(
      `INSERT INTO follow_ups (id, reservation_id, reservation_number, customer_name, employee_id, employee_name, status, action, notes, follow_up_date, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'متابعة من المساعد الذكي', $8, $9, NOW(), NOW())`,
      [fuId, resRow.id, resRow.reservation_number, resRow.customer_name, session.user.id, session.user.name, str(actionPayload.status || 'قيد المتابعة'), str(actionPayload.notes || ''), todayYmd]
    );
    return { executed: true, type: actionType, followUpId: fuId, reservationNumber: resRow.reservation_number };
  }

  if (actionType === 'create_draft') {
    const draftId = genId('DRF');
    const title = str(actionPayload.title || 'مسودة جديدة');
    const content = String(actionPayload.content ?? '');
    const draftType = str(actionPayload.draftType || 'note');
    await executor.query(
      `INSERT INTO workspace_drafts (id, user_id, draft_type, title, content, status, version, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'draft',1,NOW(),NOW())`,
      [draftId, session.user.id, draftType, title, content]
    );
    return { executed: true, type: actionType, draftId, title, draftType };
  }

  if (actionType === 'create_kb_note') {
    const noteId = genId('KBA');
    const title = str(actionPayload.title || 'ملاحظة جديدة');
    const content = str(actionPayload.content);
    await executor.query(
      `INSERT INTO kb_articles (id, title, content, content_format, category_id, info_type, version, created_by_id, created_by_name, updated_by_id, updated_by_name, created_at, updated_at)
       VALUES ($1,$2,$3,'markdown','cat_personal','general',1,$4,$5,$4,$5,NOW(),NOW())`,
      [noteId, title, content, session.user.id, session.user.name]
    ).catch(async () => {
      await executor.query(
        `INSERT INTO kb_faqs (id, question, answer_text, answer_html, category, created_by_id, created_by_name, created_at, updated_at)
         VALUES ($1, $2, $3, $3, 'ملاحظات شخصية', $4, $5, NOW(), NOW())`,
        [noteId, title, content, session.user.id, session.user.name]
      );
    });
    return { executed: true, type: actionType, noteId, title };
  }

  throw new Error('UNSUPPORTED_AI_ACTION: نوع الإجراء غير مدعوم.');
}
