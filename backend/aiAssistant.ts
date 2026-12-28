import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import { crmCore } from './auth.js';
import type { DbExecutor } from './db.js';
import { resolveServerConfig } from './serverConfig.js';

const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const DEFAULT_GEMINI_MODEL = 'gemini-helium';

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export type AiProviderKind = 'nvidia' | 'openai_compatible' | 'gemini' | 'none';

export interface ResolvedAiConfig {
  configured: boolean;
  provider: AiProviderKind;
  providerLabel: string;
  baseUrl: string;
  model: string;
  stream: boolean;
  apiKey: string;
  missingReason: string;
  warnings: string[];
}

export function resolveAiConfig(env: NodeJS.ProcessEnv = process.env): ResolvedAiConfig {
  const rawProvider = str(env.AI_PROVIDER).toLowerCase();
  const rawBaseUrl = str(env.AI_BASE_URL).replace(/\/+$/, '');
  const rawApiKey = str(env.AI_API_KEY);
  const rawModel = str(env.AI_MODEL);
  const rawStream = str(env.AI_STREAM).toLowerCase();
  const geminiKey = str(env.GEMINI_API_KEY);
  const warnings: string[] = [];

  if (env.AI_STREAN && !env.AI_STREAM) {
    warnings.push('تم رصد متغير البيئة AI_STREAN (خطأ إملائي). الاسم الصحيح هو AI_STREAM.');
  }

  const wantsNvidia = rawProvider === 'nvidia' || (!rawProvider && /nvidia\.com/i.test(rawBaseUrl));
  const wantsOpenAiCompat = rawProvider === 'openai' || rawProvider === 'openai_compatible' || (!rawProvider && Boolean(rawBaseUrl) && !wantsNvidia);
  const wantsGemini = rawProvider === 'gemini';

  if (wantsNvidia || wantsOpenAiCompat) {
    const provider: AiProviderKind = wantsNvidia ? 'nvidia' : 'openai_compatible';
    const baseUrl = rawBaseUrl || (wantsNvidia ? DEFAULT_NVIDIA_BASE_URL : '');
    const model = rawModel || (wantsNvidia ? DEFAULT_NVIDIA_MODEL : '');
    const stream = rawStream ? !['false', '0', 'no', 'off'].includes(rawStream) : wantsNvidia;

    if (!rawApiKey) {
      return {
        configured: false,
        provider,
        providerLabel: wantsNvidia ? 'NVIDIA Nemotron API' : 'OpenAI-Compatible API',
        baseUrl,
        model,
        stream,
        apiKey: '',
        missingReason: 'AI_API_KEY غير مضبوط في متغيرات البيئة على الخادم.',
        warnings
      };
    }
    if (!baseUrl) {
      return {
        configured: false,
        provider,
        providerLabel: 'OpenAI-Compatible API',
        baseUrl: '',
        model,
        stream,
        apiKey: rawApiKey,
        missingReason: 'AI_BASE_URL غير مضبوط في متغيرات البيئة على الخادم.',
        warnings
      };
    }
    if (!model) {
      return {
        configured: false,
        provider,
        providerLabel: wantsNvidia ? 'NVIDIA Nemotron API' : 'OpenAI-Compatible API',
        baseUrl,
        model: '',
        stream,
        apiKey: rawApiKey,
        missingReason: 'AI_MODEL غير مضبوط في متغيرات البيئة على الخادم.',
        warnings
      };
    }
    return {
      configured: true,
      provider,
      providerLabel: wantsNvidia ? 'NVIDIA Nemotron API' : 'OpenAI-Compatible API',
      baseUrl,
      model,
      stream,
      apiKey: rawApiKey,
      missingReason: '',
      warnings
    };
  }

  if (rawApiKey && !wantsGemini) {
    const baseUrl = rawBaseUrl || DEFAULT_NVIDIA_BASE_URL;
    const model = rawModel || DEFAULT_NVIDIA_MODEL;
    const stream = rawStream ? !['false', '0', 'no', 'off'].includes(rawStream) : true;
    return {
      configured: true,
      provider: 'nvidia',
      providerLabel: 'NVIDIA Nemotron API',
      baseUrl,
      model,
      stream,
      apiKey: rawApiKey,
      missingReason: '',
      warnings
    };
  }

  if (geminiKey) {
    return {
      configured: true,
      provider: 'gemini',
      providerLabel: 'Google Gemini Server',
      baseUrl: '',
      model: rawModel || DEFAULT_GEMINI_MODEL,
      stream: false,
      apiKey: geminiKey,
      missingReason: '',
      warnings
    };
  }

  return {
    configured: false,
    provider: 'none',
    providerLabel: 'غير مفعّل',
    baseUrl: rawBaseUrl || DEFAULT_NVIDIA_BASE_URL,
    model: rawModel || DEFAULT_NVIDIA_MODEL,
    stream: rawStream ? !['false', '0', 'no', 'off'].includes(rawStream) : true,
    apiKey: '',
    missingReason: 'لم يتم ضبط AI_API_KEY (لـ NVIDIA Nemotron) أو GEMINI_API_KEY في متغيرات البيئة على الخادم.',
    warnings
  };
}

export function stripReasoningAndThinkTags(rawText: string): string {
  const input = String(rawText ?? '');
  return input
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .replace(/<\/?(?:think|thinking|reasoning)>/gi, '')
    .trim();
}

export function parseOpenAiSseStream(sseText: string): { content: string; model: string; finishReason: string } {
  const lines = String(sseText || '').split(/\r?\n/);
  const parts: string[] = [];
  let model = '';
  let finishReason = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const obj = JSON.parse(payload);
      if (obj?.model && !model) model = str(obj.model);
      const choice = Array.isArray(obj?.choices) ? obj.choices[0] : null;
      if (choice?.finish_reason) finishReason = str(choice.finish_reason);
      // Strictly take delta.content ONLY; never expose delta.reasoning_content
      const contentChunk = choice?.delta?.content ?? choice?.message?.content;
      if (typeof contentChunk === 'string' && contentChunk.length > 0) {
        parts.push(contentChunk);
      }
    } catch {
      // Ignore malformed keepalive or partial SSE comments
    }
  }
  return {
    content: stripReasoningAndThinkTags(parts.join('')),
    model,
    finishReason
  };
}

export interface OpenAiChatResult {
  content: string;
  model: string;
  latencyMs: number;
  usedStream: boolean;
  httpStatus: number;
}

export async function callOpenAiCompatibleChat(
  cfg: ResolvedAiConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  opts: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    maxTokens?: number;
    temperature?: number;
    forceNonStream?: boolean;
  } = {}
): Promise<OpenAiChatResult> {
  if (!cfg.configured || !cfg.apiKey || !cfg.baseUrl || !cfg.model) {
    throw new Error(`AI_NOT_CONFIGURED: ${cfg.missingReason || 'إعدادات المساعد الذكي غير مكتملة على الخادم.'}`);
  }
  const fetchFn = opts.fetchFn || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('AI_RUNTIME_ERROR: fetch غير متاح في بيئة التشغيل الحالية.');
  }
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const useStream = opts.forceNonStream ? false : Boolean(cfg.stream);
  const timeoutMs = Math.max(3000, Math.min(90000, Number(opts.timeoutMs || 45000)));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedMs = Date.now();

  try {
    const resp = await fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
        Accept: useStream ? 'text/event-stream, application/json' : 'application/json'
      },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature: typeof opts.temperature === 'number' ? opts.temperature : 0.25,
        max_tokens: typeof opts.maxTokens === 'number' ? opts.maxTokens : 1200,
        stream: useStream
      }),
      signal: controller.signal
    });

    const latencyMs = Math.max(1, Date.now() - startedMs);
    if (!resp.ok) {
      let errDetail = '';
      try {
        const errBody = await resp.text();
        try {
          const parsedErr = JSON.parse(errBody);
          errDetail = str(parsedErr?.error?.message || parsedErr?.message || parsedErr?.detail || '');
        } catch {
          errDetail = str(errBody).slice(0, 180);
        }
      } catch {
        errDetail = '';
      }
      if (resp.status === 401 || resp.status === 403) {
        throw new Error(`AI_AUTH_ERROR (${resp.status}): مفتاح الذكاء الاصطناعي (AI_API_KEY) مرفوض أو غير صالح.${errDetail ? ` [${errDetail}]` : ''}`);
      }
      if (resp.status === 404) {
        throw new Error(`AI_MODEL_NOT_FOUND (404): النموذج (${cfg.model}) أو الرابط (${cfg.baseUrl}) غير موجود.${errDetail ? ` [${errDetail}]` : ''}`);
      }
      if (resp.status === 429) {
        throw new Error(`AI_RATE_LIMITED (429): تم تجاوز حد الطلبات لمزود الذكاء الاصطناعي مؤقتاً.`);
      }
      throw new Error(`AI_HTTP_${resp.status}: فشل الاتصال بمزود الذكاء الاصطناعي.${errDetail ? ` [${errDetail}]` : ''}`);
    }

    const contentType = str(resp.headers?.get?.('content-type')).toLowerCase();
    const rawBody = await resp.text();

    if (useStream || contentType.includes('text/event-stream') || rawBody.trimStart().startsWith('data:')) {
      const parsed = parseOpenAiSseStream(rawBody);
      if (!parsed.content) {
        // Fallback: some proxies ignore stream:true and return regular JSON
        try {
          const asJson = JSON.parse(rawBody);
          const jsonContent = stripReasoningAndThinkTags(
            str(asJson?.choices?.[0]?.message?.content ?? '')
          );
          if (jsonContent) {
            return {
              content: jsonContent,
              model: str(asJson?.model || cfg.model),
              latencyMs,
              usedStream: false,
              httpStatus: resp.status
            };
          }
        } catch {
          // Not JSON either
        }
      }
      return {
        content: parsed.content,
        model: parsed.model || cfg.model,
        latencyMs,
        usedStream: true,
        httpStatus: resp.status
      };
    }

    const data = JSON.parse(rawBody || '{}');
    const content = stripReasoningAndThinkTags(str(data?.choices?.[0]?.message?.content ?? ''));
    return {
      content,
      model: str(data?.model || cfg.model),
      latencyMs,
      usedStream: false,
      httpStatus: resp.status
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`AI_TIMEOUT: انتهت مهلة الاتصال بمزود الذكاء الاصطناعي (${Math.round(timeoutMs / 1000)} ثانية).`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
    openSyncErrors: number;
  };
  targetedReservation: Record<string, any> | null;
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
  monitoringSummary: {
    lastSyncError: string;
    consecutiveErrors: number;
    openSyncErrors: Array<{ externalId: string; errorType: string; errorMessage: string; createdAt: string }>;
    recentSyncJobs: Array<{ jobType: string; status: string; received: number; inserted: number; updated: number; failed: number; startedAt: string }>;
  };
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

export function getAiStatus(env: NodeJS.ProcessEnv = process.env) {
  const cfg = resolveAiConfig(env);
  return {
    configured: cfg.configured,
    provider: cfg.provider,
    providerLabel: cfg.providerLabel,
    model: cfg.model,
    baseUrl: cfg.provider === 'gemini' ? 'google-genai-sdk' : cfg.baseUrl,
    stream: cfg.stream,
    missingReason: cfg.missingReason,
    warnings: cfg.warnings,
    capabilities: [
      'analysis',
      'booking_lookup',
      'overdue_detection',
      'daily_priorities',
      'kb_search',
      'sync_error_analysis',
      'follow_up_proposal',
      'draft_proposal',
      'activity_summary'
    ]
  };
}

export async function testAiConnection(
  opts: { env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch; timeoutMs?: number } = {}
) {
  const cfg = resolveAiConfig(opts.env || process.env);
  if (!cfg.configured) {
    return {
      ok: false,
      errorCode: 'AI_NOT_CONFIGURED',
      provider: cfg.provider,
      providerLabel: cfg.providerLabel,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      message: cfg.missingReason,
      warnings: cfg.warnings,
      checkedAt: new Date().toISOString()
    };
  }
  const startedMs = Date.now();
  try {
    if (cfg.provider === 'nvidia' || cfg.provider === 'openai_compatible') {
      const res = await callOpenAiCompatibleChat(
        cfg,
        [
          { role: 'system', content: 'Respond with exactly OK.' },
          { role: 'user', content: 'ping' }
        ],
        {
          fetchFn: opts.fetchFn,
          timeoutMs: opts.timeoutMs || 20000,
          maxTokens: 16,
          temperature: 0,
          forceNonStream: true
        }
      );
      return {
        ok: true,
        provider: cfg.provider,
        providerLabel: cfg.providerLabel,
        model: res.model || cfg.model,
        baseUrl: cfg.baseUrl,
        streamConfigured: cfg.stream,
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
        replyPreview: res.content.slice(0, 40),
        warnings: cfg.warnings,
        checkedAt: new Date().toISOString()
      };
    }

    const ai = new GoogleGenAI({
      apiKey: cfg.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    const interaction = await ai.interactions.create({
      model: cfg.model,
      system_instruction: 'Respond with exactly OK.',
      input: 'ping',
      generation_config: { thinking_level: 'low' },
      store: false
    });
    return {
      ok: true,
      provider: 'gemini',
      providerLabel: cfg.providerLabel,
      model: cfg.model,
      baseUrl: 'google-genai-sdk',
      streamConfigured: false,
      httpStatus: 200,
      latencyMs: Math.max(1, Date.now() - startedMs),
      replyPreview: str(interaction.output_text).slice(0, 40),
      warnings: cfg.warnings,
      checkedAt: new Date().toISOString()
    };
  } catch (err: any) {
    const msg = str(err?.message || 'AI_CONNECTION_FAILED');
    return {
      ok: false,
      errorCode: msg.split(':')[0] || 'AI_CONNECTION_FAILED',
      provider: cfg.provider,
      providerLabel: cfg.providerLabel,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      latencyMs: Math.max(1, Date.now() - startedMs),
      message: msg,
      warnings: cfg.warnings,
      checkedAt: new Date().toISOString()
    };
  }
}

export function extractBookingNumberFromPrompt(prompt: string): string {
  const clean = String(prompt || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const explicit = clean.match(/(?:رقم|حجز|#|booking|res(?:ervation)?)\s*#?\s*([A-Za-z0-9-]{3,20})/i);
  if (explicit) return explicit[1].trim();
  const bareNum = clean.match(/\b(\d{3,10})\b/);
  return bareNum ? bareNum[1].trim() : '';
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

async function lookupTargetedReservation(executor: DbExecutor, bookingRef: string): Promise<Record<string, any> | null> {
  const clean = str(bookingRef);
  if (!clean) return null;
  const res = await executor.query<any>(
    `SELECT id, reservation_number, source_reservation_id, external_id, reference_number,
            customer_name, customer_phone, company_name, branch_name, car_name,
            start_date, start_time, end_date, end_time, extended_until_date, extended_until_time,
            internal_status, original_status_ar, original_status_code, total_amount,
            has_problem, last_sync_at, updated_at
       FROM reservations
      WHERE deleted_at IS NULL
        AND (reservation_number = $1
             OR source_reservation_id = $1
             OR external_id = $1
             OR reference_number = $1
             OR reservation_number ILIKE $2)
      ORDER BY CASE WHEN reservation_number = $1 THEN 0 ELSE 1 END, updated_at DESC
      LIMIT 1`,
    [clean, `%${clean}`]
  ).catch(() => ({ rows: [] }));
  const row = res.rows?.[0];
  if (!row) return null;

  const [extRes, fuRes, prbRes] = await Promise.all([
    executor.query<any>(
      `SELECT id, end_date, end_time, status_code, payment_status, is_accepted_and_paid
         FROM extensions WHERE reservation_id = $1 ORDER BY end_date DESC LIMIT 10`,
      [row.id]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, status, action, notes, follow_up_date, employee_name
         FROM follow_ups WHERE reservation_id = $1 OR reservation_number = $2 ORDER BY updated_at DESC LIMIT 10`,
      [row.id, str(row.reservation_number)]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT problem_number, priority, status, description, created_at
         FROM problems WHERE deleted_at IS NULL AND (reservation_id = $1 OR reservation_number = $2) ORDER BY created_at DESC LIMIT 10`,
      [row.id, str(row.reservation_number)]
    ).catch(() => ({ rows: [] }))
  ]);

  return {
    id: str(row.id),
    reservationNumber: str(row.reservation_number),
    externalId: str(row.external_id || row.source_reservation_id),
    customerName: str(row.customer_name),
    customerPhone: str(row.customer_phone),
    companyName: str(row.company_name),
    branchName: str(row.branch_name),
    carName: str(row.car_name),
    startDate: str(row.start_date),
    startTime: str(row.start_time),
    endDate: str(row.extended_until_date || row.end_date),
    endTime: str(row.extended_until_time || row.end_time),
    originalStatusCode: str(row.original_status_code),
    originalStatusAr: str(row.original_status_ar),
    internalStatus: str(row.internal_status),
    totalAmount: row.total_amount === null || row.total_amount === undefined ? null : Number(row.total_amount),
    hasProblem: Boolean(row.has_problem),
    lastSyncAt: row.last_sync_at instanceof Date ? row.last_sync_at.toISOString() : str(row.last_sync_at),
    extensions: (extRes.rows || []).map((e: any) => ({
      endDate: str(e.end_date),
      endTime: str(e.end_time),
      statusCode: str(e.status_code),
      paymentStatus: str(e.payment_status),
      isAcceptedAndPaid: Boolean(e.is_accepted_and_paid)
    })),
    followUps: (fuRes.rows || []).map((f: any) => ({
      status: str(f.status),
      action: str(f.action),
      notes: str(f.notes).slice(0, 160),
      date: str(f.follow_up_date),
      employee: str(f.employee_name)
    })),
    problems: (prbRes.rows || []).map((p: any) => ({
      problemNumber: str(p.problem_number),
      priority: str(p.priority),
      status: str(p.status),
      description: str(p.description).slice(0, 160)
    }))
  };
}

export async function buildGroundedOperationalContext(
  executor: DbExecutor,
  session: AuthSession,
  userPrompt: string
): Promise<AiGroundedContext> {
  const nowMs = Date.now();
  const todayYmd = new Date(nowMs + 3 * 3600000).toISOString().slice(0, 10);
  const tomorrowYmd = new Date(nowMs + 27 * 3600000).toISOString().slice(0, 10);
  const userRole = str(session.user?.role).toLowerCase();
  const userPerms = Array.isArray((session.user as any)?.permissions) ? (session.user as any).permissions : [];
  // Unified Permissions Policy: all standard active accounts share operational read scope
  const canViewAll =
    ['developer', 'owner', 'general_manager', 'manager', 'supervisor', 'employee', 'staff'].includes(userRole) ||
    userPerms.includes('all') ||
    userPerms.includes('view_all_reservations');

  const resScopeSql = canViewAll ? 'WHERE r.deleted_at IS NULL' : `WHERE r.deleted_at IS NULL AND r.assigned_employee_ids @> $1::jsonb`;
  const resScopeParams = canViewAll ? [] : [JSON.stringify([session.user.id])];
  const mentionedBooking = extractBookingNumberFromPrompt(userPrompt);

  const [resRows, extRows, fuRows, prbRows, syncRes, syncErrRes, syncJobsRes, actRes, serverCfg, targetedRes] = await Promise.all([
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
      `SELECT status, last_success_at, last_run_at, last_error, canonical_status, consecutive_errors FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT external_id, error_type, error_message, created_at FROM sync_errors WHERE status IN ('open', 'retrying') ORDER BY created_at DESC LIMIT 10`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT job_type, status, records_received, records_inserted, records_updated, records_failed, started_at FROM sync_jobs ORDER BY started_at DESC LIMIT 6`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT action_type, entity_type, details, created_at FROM activity_log ORDER BY created_at DESC LIMIT 15`
    ).catch(() => ({ rows: [] })),
    resolveServerConfig(executor).catch(() => ({ rgToken: '' } as any)),
    mentionedBooking ? lookupTargetedReservation(executor, mentionedBooking) : Promise.resolve(null)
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
  let overdueCount = 0;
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
        overdueCount += 1;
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
  const lastSyncIso = rawLastSync instanceof Date ? rawLastSync.toISOString() : str(rawLastSync);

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
      openProblems: (prbRows.rows || []).length,
      openSyncErrors: (syncErrRes.rows || []).length
    },
    targetedReservation: targetedRes,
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
    monitoringSummary: {
      lastSyncError: str(syncRow.last_error),
      consecutiveErrors: Number(syncRow.consecutive_errors || 0),
      openSyncErrors: (syncErrRes.rows || []).map((e: any) => ({
        externalId: str(e.external_id),
        errorType: str(e.error_type),
        errorMessage: str(e.error_message).slice(0, 160),
        createdAt: e.created_at instanceof Date ? e.created_at.toISOString() : str(e.created_at)
      })),
      recentSyncJobs: (syncJobsRes.rows || []).map((j: any) => ({
        jobType: str(j.job_type),
        status: str(j.status),
        received: Number(j.records_received || 0),
        inserted: Number(j.records_inserted || 0),
        updated: Number(j.records_updated || 0),
        failed: Number(j.records_failed || 0),
        startedAt: j.started_at instanceof Date ? j.started_at.toISOString() : str(j.started_at)
      }))
    },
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
  payload: Record<string, any> = {},
  deps: { env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch } = {}
) {
  const prompt = str(payload.message || payload.prompt);
  if (!prompt) {
    throw new Error('VALIDATION_ERROR: يرجى كتابة رسالتك للمساعد الذكي.');
  }
  const lang = str(payload.lang) === 'en' ? 'en' : 'ar';
  const aiCfg = resolveAiConfig(deps.env || process.env);
  if (!aiCfg.configured) {
    throw new Error(
      lang === 'en'
        ? `AI_NOT_CONFIGURED: ${aiCfg.missingReason || 'AI provider key is not configured on the server.'}`
        : `AI_NOT_CONFIGURED: ${aiCfg.missingReason || 'مفتاح المساعد الذكي غير مضبوط في متغيرات البيئة على الخادم.'}`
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
    '- إذا كان الحقل targetedReservation موجوداً، فاعتمد عليه كمصدر رئيسي عند الإجابة عن الحجز المطلوب.',
    '- اذكر دائماً رقم الحجز عند الإجابة عن أي حجز.',
    '- وضح وقت آخر تحديث/مزامنة للبيانات عند عرض الإحصائيات.',
    '- لا تعرض أي تفكير داخلي أو وسوم <think> إطلاقاً.',
    '- إذا لم تكن البيانات كافية للإجابة، قل ذلك بوضوح واقترح الخطوة العملية.',
    pendingAction ? '- يوجد إجراء مقترح يحتاج تأكيد المستخدم قبل التنفيذ؛ أخبر المستخدم أنه جاهز للتأكيد عبر بطاقة الإجراء أدناه وأنه لن يُنفّذ تلقائياً.' : '',
    '- أجب بإيجاز وتنظيم واضح بالعربية (أو الإنجليزية إذا سُئلت بالإنجليزية).'
  ].filter(Boolean).join('\n');

  const inputPayload = `السؤال الحالي: ${prompt}\n\nالبيانات الحية الموثقة من قاعدة البيانات (تاريخ الاستخراج: ${context.generatedAt}):\n${JSON.stringify(context)}`;

  let replyText = '';
  let usedModel = aiCfg.model;
  let latencyMs = 0;

  if (aiCfg.provider === 'nvidia' || aiCfg.provider === 'openai_compatible') {
    const res = await callOpenAiCompatibleChat(
      aiCfg,
      [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: inputPayload }
      ],
      { fetchFn: deps.fetchFn }
    );
    replyText = stripReasoningAndThinkTags(res.content);
    usedModel = res.model || aiCfg.model;
    latencyMs = res.latencyMs;
  } else {
    const startedMs = Date.now();
    const ai = new GoogleGenAI({
      apiKey: aiCfg.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    const interaction = await ai.interactions.create({
      model: aiCfg.model,
      system_instruction: systemInstruction,
      input: inputPayload,
      generation_config: { thinking_level: 'low' },
      store: false
    });
    replyText = stripReasoningAndThinkTags(str(interaction.output_text));
    latencyMs = Math.max(1, Date.now() - startedMs);
  }

  if (!replyText) {
    replyText = lang === 'en'
      ? 'I could not generate a response from the current data snapshot.'
      : 'تعذر توليد رد من البيانات الحالية. حاول إعادة صياغة السؤال.';
  }

  const assistantMsgId = genId('AIM');
  const metaJson = {
    provider: aiCfg.provider,
    model: usedModel,
    latencyMs,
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
    provider: aiCfg.provider,
    model: usedModel,
    latencyMs,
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
      content: stripReasoningAndThinkTags(str(r.content)),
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
       WHERE deleted_at IS NULL AND (reservation_number = $1 OR source_reservation_id = $1 OR external_id = $1 OR reference_number = $1)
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
