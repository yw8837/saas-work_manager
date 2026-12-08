import type { SupabaseClient } from "@supabase/supabase-js";

import { normalizeAppState, type AppState } from "@/lib/store";
import {
  customerRequestChannelOf,
  type BriefAnswerInput,
  type BriefAnswerResult,
  type BriefQuestion,
  type CustomerRequest,
  type Job,
  type RevisionUsage,
} from "@/lib/domain";

export type HostedWorkspaceDocument = {
  state: AppState;
  documentVersion: number;
  updatedAt: string;
};

export type PublicRevisionSummary = {
  jobKey: string;
  title: string;
  packageName: string;
  included: number;
  used: number;
  remaining: number;
  /** 아래는 get_workspace_revision_view가 있는 DB에서만 채워진다. */
  dueDate?: string;
  tasksTotal?: number;
  tasksDone?: number;
  hasOpenRevision?: boolean;
  workerName?: string;
  /** 아래는 20261101140000 migration 뒤에만 채워진다. 접수됐지만 작업자가 아직 처리하지 않은 요청 수. */
  pending?: number;
  /** 작업자가 정한 '시작 전 받을 자료' 중 아직 받지 못한 것의 이름. */
  intakePending?: string[];
  /** 아래는 20261103120000 migration 뒤에만 채워진다. 완료된 일감이면 completed(새 요청은 못 받음). */
  jobStatus?: "active" | "completed";
  /** 일감을 완료한 시각(ISO). 완료 화면 날짜에 쓴다. */
  completedAt?: string;
  /** 고객이 링크로 남긴 요청과 처리 상태(최근 것부터, 원문만). 20261118120000 뒤에는 작업자가 직접 적은 요청도 원문 없이 받은 경로만 섞여 온다. */
  requests?: CustomerRequest[];
  /** 아래는 20261117120000 migration 뒤에만 채워진다. 확정된 추가 작업의 건수와 그로 늘어난 기간(일). 금액은 받지 않는다. */
  addonsConfirmed?: number;
  addonDays?: number;
  /** 아래는 20261207120000 migration 뒤에만 채워진다. 착수 전 질문 중 아직 답을 받지 못한 것의 질문 글(최대 5개). 메모는 받지 않는다. */
  briefPending?: string[];
};

/** 서버가 준 개수·일수: 열이 없으면(옛 서버) 비워 두고, 0 이상 정수가 아니면 0으로 본다. */
function parseCount(value: unknown): number | undefined {
  if (value == null) return undefined;
  const count = typeof value === "number" ? value : Number.NaN;
  return Number.isInteger(count) && count >= 0 ? count : 0;
}

const CUSTOMER_REQUEST_STATUSES = new Set<CustomerRequest["status"]>(["pending", "done", "extra", "rejected"]);

/**
 * 서버가 준 요청 목록에서 모양이 맞는 것만 남긴다. 모르는 상태는 버린다.
 * source가 "manual"이면 작업자가 직접 적은 요청이다(20261118120000 뒤). 받은 경로만 읽고, 원문이 실려 와도 읽지 않는다.
 * 그 밖은 고객 링크 요청으로 읽고 원문이 비면 버린다(옛 서버는 source를 보내지 않는다).
 */
function parseCustomerRequests(value: unknown): CustomerRequest[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: CustomerRequest[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const status = item.status as CustomerRequest["status"];
    if (!CUSTOMER_REQUEST_STATUSES.has(status)) continue;
    const sequence = typeof item.sequence === "number" && Number.isInteger(item.sequence) && item.sequence > 0 ? item.sequence : undefined;
    const base = {
      status,
      ...(status === "done" && sequence ? { sequence } : {}),
      ...(typeof item.submittedAt === "string" && item.submittedAt ? { submittedAt: item.submittedAt } : {}),
    };
    if (item.source === "manual") {
      result.push({ ...base, source: "manual", channel: customerRequestChannelOf(item.channel) });
    } else {
      if (typeof item.body !== "string" || !item.body.trim()) continue;
      result.push({ ...base, body: item.body.trim().slice(0, 4000) });
    }
    if (result.length === 20) break;
  }
  return result;
}

export type PublicRevisionReceipt = {
  requestId: string;
  /** migration 전 DB는 used/extra_scope, 뒤에는 pending(확인 대기)을 돌려준다. */
  usage: RevisionUsage;
  sequence: number | null;
  submittedAt: string;
  remaining: number;
};

export class HostedWorkspaceConflictError extends Error {
  constructor(message = "다른 기기에서 먼저 저장했어요. 최신 내용을 다시 불러와주세요.") {
    super(message);
    this.name = "HostedWorkspaceConflictError";
  }
}

/**
 * 서버가 요금제 한도를 막았을 때 던진다.
 * 충돌과 달리 다시 시도해도 결과가 같으므로, 화면에서 재시도 대신 정리·업그레이드를 안내해야 한다.
 */
export class HostedPlanLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostedPlanLimitError";
  }
}

/** 서버가 던지는 식별자를 그대로 보여주면 안 된다. 사람이 읽을 문장으로 바꾼다. */
const PLAN_LIMIT_MESSAGES: Record<string, string> = {
  plan_active_jobs_exceeded:
    "지금 요금제로 동시에 진행할 수 있는 일감 수를 넘었어요. 끝난 일감을 완료 처리하거나 요금제를 올려주세요.",
  plan_total_jobs_exceeded:
    "무료 요금제에서 만들 수 있는 일감 수를 다 썼어요. 계속 쓰려면 요금제를 올려주세요.",
  plan_packages_exceeded:
    "지금 요금제로 저장할 수 있는 패키지 수를 넘었어요. 쓰지 않는 패키지를 지우거나 요금제를 올려주세요.",
  plan_options_exceeded:
    "지금 요금제로 저장할 수 있는 옵션 수를 넘었어요. 쓰지 않는 옵션을 지우거나 요금제를 올려주세요.",
  plan_limits_missing:
    "요금제 정보를 확인하지 못해 저장을 멈췄어요. 잠시 뒤 다시 시도하고, 계속되면 알려주세요.",
};

function planLimitMessage(serverMessage: string): string | null {
  for (const [code, message] of Object.entries(PLAN_LIMIT_MESSAGES)) {
    if (serverMessage.includes(code)) return message;
  }
  return null;
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  return data && typeof data === "object" ? data as T : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isHostedWorkspaceState(value: unknown): value is AppState {
  if (!isRecord(value)) return false;
  if (
    value.version !== 2
    || !Array.isArray(value.packages)
    || !Array.isArray(value.options)
    || !Array.isArray(value.jobs)
    || !isRecord(value.settings)
  ) return false;

  const packagesValid = value.packages.every((item) =>
    isRecord(item)
    && typeof item.id === "string"
    && typeof item.name === "string"
    && Array.isArray(item.tasks));
  const optionsValid = value.options.every((item) =>
    isRecord(item)
    && typeof item.id === "string"
    && typeof item.name === "string"
    && Array.isArray(item.taskDeltas));
  const jobsValid = value.jobs.every((item) =>
    isRecord(item)
    && typeof item.id === "string"
    && typeof item.clientLabel === "string"
    && isRecord(item.packageSnapshot)
    && typeof item.packageSnapshot.name === "string"
    && Array.isArray(item.optionSnapshots)
    && Array.isArray(item.tasks)
    && Array.isArray(item.revisions)
    && Array.isArray(item.addons)
    && Array.isArray(item.links)
    && typeof item.revisionPortalToken === "string"
    && isSecurePortalToken(item.revisionPortalToken)
    && ["active", "completed", "archived"].includes(String(item.status)));
  return packagesValid && optionsValid && jobsValid;
}

function toBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let result = "";
  let buffer = 0;
  let bits = 0;

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      result += alphabet[(buffer >> bits) & 63];
    }
  }

  if (bits > 0) result += alphabet[(buffer << (6 - bits)) & 63];
  return result;
}

export function createSecurePortalToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function isSecurePortalToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43,128}$/.test(value);
}

export function prepareStateForHosted(state: AppState): AppState {
  return {
    ...state,
    packages: state.packages.map((item) => ({ ...item, tasks: item.tasks.map((task) => ({ ...task })) })),
    options: state.options.map((item) => ({
      ...item,
      taskDeltas: item.taskDeltas.map((delta) => delta.kind === "add"
        ? { kind: "add" as const, task: { ...delta.task } }
        : { kind: "remove" as const, taskKey: delta.taskKey }),
    })),
    jobs: state.jobs.map((job) => ({
      ...job,
      revisionPortalToken: isSecurePortalToken(job.revisionPortalToken)
        ? job.revisionPortalToken
        : createSecurePortalToken(),
      tasks: job.tasks.map((task) => ({ ...task })),
      revisions: job.revisions.map((revision) => ({ ...revision })),
      addons: job.addons.map((addon) => ({ ...addon, tasks: addon.tasks.map((task) => ({ ...task })) })),
      links: job.links.map((link) => ({ ...link })),
    })),
    settings: { ...state.settings },
  };
}

/**
 * `base` 질문이 이미 알고 있는 고객 답 시각: 지금 있는 답의 customerAnsweredAt과 '답 지우기'로 지운 답의 clearedCustomerAnsweredAt 가운데 늦은 것.
 * 시각은 앱의 toISOString 모양이라 글자 비교가 곧 시각 비교다.
 */
function knownCustomerAnswerAt(base: unknown): string | undefined {
  if (!isRecord(base)) return undefined;
  const stamps = [base.customerAnsweredAt, base.clearedCustomerAnsweredAt].filter((value): value is string => typeof value === "string");
  return stamps.length ? stamps.reduce((latest, value) => (value > latest ? value : latest)) : undefined;
}

/**
 * `candidate` 질문에 `base`보다 새로운 고객 링크 답이 있는지. 고객 답 칸은 서버 함수(submit_workspace_brief_answers)만 쓰므로
 * 답한 시각이 `base`가 아는 시각(지금 답·지운 답)보다 늦으면 새 답이다. 같은 시각이면 새 답이 아니다:
 * 제작자가 푼 '답 받음'이나 '답 지우기'로 지운 답을 서버에 남은 같은 답으로 되살리지 않는다.
 */
export function hasNewerCustomerAnswer(candidate: unknown, base: unknown): boolean {
  if (!isRecord(candidate) || typeof candidate.customerAnswer !== "string" || typeof candidate.customerAnsweredAt !== "string") return false;
  const baseAt = knownCustomerAnswerAt(base);
  return baseAt === undefined || candidate.customerAnsweredAt > baseAt;
}

/**
 * `source` 질문의 고객 답 세 칸(customerAnswer·customerAnsweredAt·answeredAt)을 `target` 질문에 옮긴다. 나머지(메모 등)는 `target` 것.
 * `source`에 '답 받음' 시각이 없으면(다른 기기가 풂) `target`의 '답 받음'은 그대로 둔다(이 기기 체크를 지우지 않는다).
 */
export function withCustomerAnswerFrom(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...target };
  delete rest.customerAnswer;
  delete rest.customerAnsweredAt;
  if (source.answeredAt !== undefined) delete rest.answeredAt;
  return {
    ...rest,
    ...(source.customerAnswer !== undefined ? { customerAnswer: source.customerAnswer } : {}),
    ...(source.customerAnsweredAt !== undefined ? { customerAnsweredAt: source.customerAnsweredAt } : {}),
    ...(source.answeredAt !== undefined ? { answeredAt: source.answeredAt } : {}),
  };
}

/** 서버본에만 있는 새 고객 답을 이 기기 질문 목록에 얹는다. 바뀐 게 없으면 같은 배열을 돌려준다. */
function withRemoteCustomerAnswers(local: BriefQuestion[] | undefined, remote: BriefQuestion[] | undefined): BriefQuestion[] | undefined {
  if (!local || !remote) return local;
  const remoteById = new Map(remote.map((question) => [question.id, question]));
  let changed = false;
  const next = local.map((question) => {
    const remoteQuestion = remoteById.get(question.id);
    if (!remoteQuestion || !hasNewerCustomerAnswer(remoteQuestion, question)) return question;
    changed = true;
    return withCustomerAnswerFrom({ ...question }, { ...remoteQuestion }) as unknown as BriefQuestion;
  });
  return changed ? next : local;
}

/**
 * A public portal update may race with an owner's local edit. We only merge
 * immutable public revision evidence automatically; unrelated cross-device
 * edits remain a visible conflict instead of being silently overwritten.
 * 2026-12-08: 고객이 링크에서 보낸 착수 전 질문 답도 같은 방식으로 얹는다. 서버본 답이 이 기기 것보다 새것일 때만 그 질문의
 * 고객 답 세 칸을 서버 것으로 바꾸고, 메모 등 나머지는 이 기기 것을 둔다(같은 답이면 제작자가 푼 '답 받음'을 되살리지 않는다).
 */
export function mergeRemoteRevisionEvidence(local: AppState, remote: AppState): AppState {
  const remoteJobs = new Map(remote.jobs.map((job) => [job.id, job]));

  return {
    ...local,
    jobs: local.jobs.map((job) => {
      const remoteJob = remoteJobs.get(job.id);
      if (!remoteJob) return job;
      const localIds = new Set(job.revisions.map((revision) => revision.id));
      const appended = remoteJob.revisions.filter((revision) => !localIds.has(revision.id));
      const briefQuestions = withRemoteCustomerAnswers(job.briefQuestions, remoteJob.briefQuestions);
      if (!appended.length && briefQuestions === job.briefQuestions) return job;
      return {
        ...job,
        ...(appended.length ? { revisions: [...job.revisions, ...appended] } : {}),
        ...(briefQuestions !== job.briefQuestions ? { briefQuestions } : {}),
        // 두 쪽 가운데 늦은 시각(이 기기 편집이 서버의 고객 답보다 늦을 수 있다).
        updatedAt: job.updatedAt > remoteJob.updatedAt ? job.updatedAt : remoteJob.updatedAt,
      };
    }),
  };
}

export async function loadHostedWorkspace(
  client: SupabaseClient,
  ownerId: string,
): Promise<HostedWorkspaceDocument | null> {
  const { data, error } = await client
    .from("workspace_documents")
    .select("state, document_version, updated_at")
    .eq("owner_id", ownerId)
    .maybeSingle();

  if (error) throw new Error(`작업공간을 불러오지 못했어요: ${error.message}`);
  if (!data) return null;

  if (!isHostedWorkspaceState(data.state)) {
    throw new Error("작업공간 데이터 형식이 손상됐어요. 백업 복원 또는 운영자 확인이 필요합니다.");
  }

  return {
    // 이 기능이 나오기 전에 저장된 문서에는 누적 카운터·체험 필드가 없다.
    // 로컬 저장본과 같은 규칙으로 채워야 기존 계정이 카운터 0에서 다시 시작하지 않는다.
    state: normalizeAppState(data.state),
    documentVersion: Number(data.document_version),
    updatedAt: String(data.updated_at),
  };
}

export async function saveHostedWorkspace(
  client: SupabaseClient,
  state: AppState,
  expectedVersion: number,
  idempotencyKey = crypto.randomUUID(),
): Promise<{ documentVersion: number; updatedAt: string }> {
  const { data, error } = await client.rpc("save_workspace_document", {
    p_state: state,
    p_expected_version: expectedVersion,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    if (error.message.includes("workspace_conflict") || error.code === "40001") {
      throw new HostedWorkspaceConflictError();
    }
    const limitMessage = planLimitMessage(error.message);
    if (limitMessage) throw new HostedPlanLimitError(limitMessage);
    throw new Error(`온라인 저장에 실패했어요: ${error.message}`);
  }

  const row = firstRow<{ document_version: number; updated_at: string }>(data);
  if (!row) throw new Error("온라인 저장 결과가 비어 있어요.");
  return { documentVersion: Number(row.document_version), updatedAt: String(row.updated_at) };
}

export async function syncHostedRevisionPortals(client: SupabaseClient, jobs: Job[]): Promise<void> {
  await Promise.all(jobs.map(async (job) => {
    const { error } = await client.rpc("register_workspace_revision_portal", {
      p_job_key: job.id,
      p_raw_token: job.revisionPortalToken,
      p_enabled: job.status === "active" && job.revisionPortalEnabled,
    });
    if (error) throw new Error(`고객 수정 링크에 반영하지 못했어요: ${error.message}`);
  }));
}

export async function getHostedPublicRevisionSummary(
  client: SupabaseClient,
  token: string,
): Promise<PublicRevisionSummary | null> {
  const view = await client.rpc("get_workspace_revision_view", { p_token: token });
  if (!view.error) {
    const row = firstRow<{
      job_key: string;
      title: string;
      package_name: string;
      included: number;
      used: number;
      remaining: number;
      due_date: string | null;
      tasks_total: number;
      tasks_done: number;
      has_open_revision: boolean;
      worker_name: string | null;
      pending_requests?: number | null;
      intake_pending?: unknown;
      job_status?: string | null;
      completed_at?: string | null;
      requests?: unknown;
      addons_confirmed?: unknown;
      addon_days?: unknown;
      brief_pending?: unknown;
    }>(view.data);
    return row ? {
      jobKey: row.job_key,
      title: row.title,
      packageName: row.package_name,
      included: Number(row.included),
      used: Number(row.used),
      remaining: Number(row.remaining),
      dueDate: row.due_date ?? undefined,
      tasksTotal: Number(row.tasks_total),
      tasksDone: Number(row.tasks_done),
      hasOpenRevision: Boolean(row.has_open_revision),
      workerName: row.worker_name ?? undefined,
      // 이전 판 함수에는 이 열이 없다. 없으면 비워 두고 화면은 그 줄을 그리지 않는다.
      pending: row.pending_requests == null ? undefined : Number(row.pending_requests),
      intakePending: Array.isArray(row.intake_pending)
        ? row.intake_pending.filter((label): label is string => typeof label === "string" && label.trim() !== "").slice(0, 20)
        : undefined,
      // 이전 판 함수에는 아래 열이 없다. 없으면 진행 중으로 보고 목록은 그리지 않는다.
      jobStatus: row.job_status === "completed" || row.job_status === "active" ? row.job_status : undefined,
      completedAt: typeof row.completed_at === "string" && row.completed_at ? row.completed_at : undefined,
      requests: parseCustomerRequests(row.requests),
      addonsConfirmed: parseCount(row.addons_confirmed),
      addonDays: parseCount(row.addon_days),
      // 이전 판 함수에는 이 열이 없다. 없으면 비워 두고 화면은 그 목록을 그리지 않는다.
      briefPending: Array.isArray(row.brief_pending)
        ? row.brief_pending.filter((question): question is string => typeof question === "string" && question.trim() !== "").slice(0, 5)
        : undefined,
    } : null;
  }
  // 새 함수가 아직 없는 DB(migration 적용 전)에서는 기존 요약 함수로 되돌아간다.
  const { data, error } = await client.rpc("get_workspace_revision_summary", { p_token: token });
  // 두 함수가 모두 오류면 링크가 꺼진 게 아니라 불러오기에 실패한 것이다(끈 링크·틀린 주소는 오류 없이 빈 결과).
  if (error) throw new Error("고객 화면을 불러오지 못했어요.");
  const row = firstRow<{
    job_key: string;
    title: string;
    package_name: string;
    included: number;
    used: number;
    remaining: number;
  }>(data);
  return row ? {
    jobKey: row.job_key,
    title: row.title,
    packageName: row.package_name,
    included: Number(row.included),
    used: Number(row.used),
    remaining: Number(row.remaining),
  } : null;
}

export async function submitHostedPublicRevision(
  client: SupabaseClient,
  input: { token: string; body: string; clientLabel?: string; idempotencyKey?: string },
): Promise<PublicRevisionReceipt> {
  const { data, error } = await client.rpc("submit_workspace_revision_request", {
    p_token: input.token,
    p_body: input.body,
    p_client_label: input.clientLabel?.trim() || null,
    p_idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
  });

  if (error) {
    if (error.message.includes("rate_limited")) {
      throw new Error("요청이 너무 빨라요. 잠시 뒤 다시 시도해주세요.");
    }
    if (error.message.includes("invalid_revision_request")) {
      throw new Error("수정 요청 내용을 두 글자 이상, 4,000자 이하로 적어 주세요.");
    }
    if (error.message.includes("pending_request_limit")) {
      throw new Error("아직 확인하지 않은 요청이 많아요. 작업자가 확인한 뒤 다시 남겨 주세요.");
    }
    throw new Error("수정 요청을 저장하지 못했어요. 링크 상태를 확인해주세요.");
  }

  const row = firstRow<{
    request_id: string;
    usage: RevisionUsage;
    sequence: number | null;
    submitted_at: string;
    remaining: number;
  }>(data);
  if (!row) throw new Error("수정 요청 저장 결과가 비어 있어요.");
  return {
    requestId: row.request_id,
    usage: row.usage,
    sequence: row.sequence === null ? null : Number(row.sequence),
    submittedAt: row.submitted_at,
    remaining: Number(row.remaining),
  };
}

/**
 * 함수가 아직 없는 DB에서 PostgREST(PGRST202)나 Postgres(42883)가 돌려주는 오류인지.
 * 42883은 함수 안에서 다른 함수가 없을 때도 나므로, 오류 문구에 이 함수 이름이 있을 때만 '없는 함수'로 본다.
 */
function isMissingFunctionError(error: { code?: string; message?: string }): boolean {
  if (error.code === "PGRST202") return true;
  return error.code === "42883" && (error.message ?? "").includes("submit_workspace_brief_answers");
}

/**
 * 고객이 링크에서 착수 전 질문에 답한다(submit_workspace_brief_answers). 질문은 고객 화면에 보인 글로 보낸다.
 * 못 찾은 질문은 서버가 건너뛰므로 적은 개수가 보낸 개수보다 적을 수 있다(0도 오류 아님).
 */
export async function submitHostedBriefAnswers(
  client: SupabaseClient,
  input: { token: string; answers: BriefAnswerInput[]; idempotencyKey?: string },
): Promise<BriefAnswerResult> {
  const { data, error } = await client.rpc("submit_workspace_brief_answers", {
    p_token: input.token,
    p_answers: input.answers,
    p_idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
  });

  if (error) {
    if (isMissingFunctionError(error)) return { status: "unsupported" };
    if (error.message.includes("rate_limited")) {
      throw new Error("요청이 너무 빨라요. 잠시 뒤 다시 시도해주세요.");
    }
    if (error.message.includes("invalid_brief_answers")) {
      throw new Error("답은 질문마다 500자까지 적어 주세요.");
    }
    throw new Error("답을 보내지 못했어요. 링크 상태를 확인하고 다시 보내 주세요.");
  }

  const row = firstRow<{ answered: number; submitted_at: string }>(data);
  if (!row) throw new Error("답을 보낸 결과가 비어 있어요. 다시 보내 주세요.");
  return { status: "ok", answered: Number(row.answered) || 0 };
}
