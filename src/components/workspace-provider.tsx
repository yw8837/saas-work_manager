"use client";

import {
  addCalendarDays,
  betaExpiresAt,
  canActivateJob as canActivateJobFor,
  canCreateJob as canCreateJobFor,
  canCreateOption as canCreateOptionFor,
  canCreatePackage as canCreatePackageFor,
  cancelAddon as applyCancelledAddon,
  composeJob,
  confirmAddon as applyConfirmedAddon,
  createAddon as createAddonDraft,
  createDomainId,
  feeRateForSource,
  activeJobCount as countActiveJobs,
  getRevisionSummary,
  addRedeemedCode,
  isValidInviteCode,
  jobLimitReached,
  normalizeInviteCode,
  PLAN_LIMITS,
  completeRevision as applyCompletedRevision,
  markRevisionExtraScope as applyExtraScopeRevision,
  markStartShared as applyStartShared,
  pinLegacyCompletedAt,
  recordRevision as appendRevision,
  resolvePlanAccess,
  revertRevision as applyRevertedRevision,
  toggleIntakeItem as applyIntakeToggle,
  toggleBriefQuestion as applyBriefToggle,
  setBriefQuestionNote as applyBriefNote,
  answerBriefQuestions as applyBriefAnswers,
  clearBriefCustomerAnswer as applyClearBriefAnswer,
  markBriefAnswersSeen as applyBriefAnswersSeen,
  setJobSource as applyJobSource,
  toggleJobCompletion,
  updateJobInfo as applyJobInfo,
  updateTaskStatus,
  BETA_GRANT_DAYS,
  type BriefAnswerInput,
  type BriefQuestion,
  type CreateAddonInput,
  type Job,
  type JobLimitKind,
  type JobLink,
  type OptionTemplate,
  type OrderSource,
  type PackageTemplate,
  type Plan,
  type PlanAccess,
  type PlanLimits,
  type RevisionChannel,
  type RevisionUsage,
  type Task,
  type UpdateJobInfoInput,
} from "@/lib/domain";
import {
  applyIndustryStarter as applyIndustryStarterTo,
  createSeedState,
  loadState,
  localToday,
  mutateStoredState,
  normalizeAppState,
  recordActivityDate,
  resetState,
  saveState,
  STORAGE_KEY,
  storageKeyForUser,
  type AppSettings,
  type AppState,
  type Industry,
} from "@/lib/store";
import { clearPendingStarter } from "@/lib/starter-link";
import { deriveInAppAlerts, registerIlgamcheckServiceWorker } from "@/lib/notifications";
import { nativePlatform, nativeApiUrl } from "@/lib/native/platform";
import { subscribeNativeResume } from "@/lib/native/lifecycle";
import { initializeNativeAuth, startNativeOAuth, disposeNativeAuth, validateNativeSessionOwner } from "@/lib/native/auth-runtime";
import { initializeNativePush, disposeNativePush, disableNativePush } from "@/lib/native/push";
import { saveNativeOfflineSnapshot, clearNativeOfflineSnapshot } from "@/lib/native/offline";
import { GOOGLE_REAUTH_OWNER_SESSION_KEY, GOOGLE_REAUTH_REDIRECT_PATH } from "@/lib/supabase/reauthentication-context";
import {
  createSecurePortalToken,
  getHostedRuntimeBoundary,
  getSupabaseBrowserClient,
  hasNewerCustomerAnswer,
  loadHostedSubscription,
  loadHostedWorkspace,
  mergeRemoteRevisionEvidence,
  withCustomerAnswerFrom,
  redeemHostedInviteCode,
  type HostedSubscription,
  prepareStateForHosted,
  saveHostedWorkspace,
  syncHostedRevisionPortals,
  type StorageMode,
} from "@/lib/supabase";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

type CreateJobInput = {
  clientLabel: string;
  startDate: string;
  packageId: string;
  optionIds: string[];
  /** 주문을 받은 곳(선택). */
  source?: OrderSource;
};

type WorkspaceContextValue = AppState & {
  hydrated: boolean;
  runtimeMode: StorageMode;
  authStatus: "local" | "loading" | "signed_out" | "signed_in" | "offline" | "configuration_error";
  authError: string | null;
  userEmail: string | null;
  /** 로그인 계정 id. 로컬 모드·로그인 전에는 null. 브라우저 기록을 계정별로 나눌 때만 쓴다. */
  userId: string | null;
  saveStatus: "saved" | "saving" | "error";
  saveError: string | null;
  realtimeStatus: "local" | "idle" | "connecting" | "connected" | "error";
  realtimeError: string | null;
  alerts: ReturnType<typeof deriveInAppAlerts>;
  /** 체험·베타를 반영한 실제 플랜 */
  plan: Plan;
  /** 승급이 없을 때의 플랜 */
  basePlan: Plan;
  planAccess: PlanAccess;
  limits: PlanLimits;
  activeJobCount: number;
  canCreateJob: boolean;
  /** 새 일감을 막은 한도 종류. 막히지 않았으면 null. */
  jobLimitHit: JobLimitKind | null;
  canCreatePackage: boolean;
  canCreateOption: boolean;
  /** 베타 이용 코드를 적용한다. 성공/실패와 화면에 그대로 쓸 문구를 돌려준다. */
  activateInviteCode: (code: string) => Promise<{ ok: boolean; message: string; reason?: "already_redeemed" }>;
  signInWithGoogle: (redirectPath?: string) => Promise<void>;
  signOut: (options?: { discardUnsaved?: boolean }) => Promise<void>;
  deleteAccount: () => Promise<void>;
  createJob: (input: CreateJobInput) => string;
  toggleTask: (jobId: string, taskId: string) => void;
  /** '시작 전 받을 자료'를 받음/안 받음으로 바꾼다. 받은 것은 고객 링크 목록에서 빠진다. */
  toggleIntake: (jobId: string, itemId: string) => void;
  /** 착수 전 질문의 답을 받았다고 체크하거나 되돌린다. 답은 고객이 대화창으로 보낸다. */
  toggleBriefQuestion: (jobId: string, questionId: string) => void;
  /** 착수 전 질문 옆 한 줄 메모(선택). 비우면 지운다. */
  updateBriefNote: (jobId: string, questionId: string, note: string) => void;
  /** 고객이 링크에서 보낸 답을 지운다('답 받음'은 그대로). 개인정보를 지우는 수단이라 완료한 일감에서도 된다. */
  clearBriefAnswer: (jobId: string, questionId: string) => void;
  /** 일감 화면에서 착수 전 질문을 보면 새 답을 본 것으로 적는다. 새 답이 없으면 아무것도 저장하지 않는다. */
  markBriefAnswersSeen: (jobId: string) => void;
  toggleJobWaiting: (jobId: string) => void;
  completeJob: (jobId: string) => void;
  /** 받은 곳을 바꾸거나 지운다(undefined). 고객 링크·수정 횟수와 상관없어 완료한 일감에서도 된다. */
  setJobSource: (jobId: string, source: OrderSource | undefined) => void;
  /** 시작 안내(저장 직후 안내의 문구·링크, '시작 안내' 칩)를 처음 복사한 시각을 남긴다. 이미 남겼거나 진행 중이 아니면 그대로 둔다. */
  markStartShared: (jobId: string) => void;
  /** 고객 이름·시작일·마감일을 고친다(금액·패키지·옵션은 그대로). 잘못된 값이면 도메인 오류를 던진다. 완료한 일감에서도 된다. */
  updateJobInfo: (jobId: string, input: UpdateJobInfoInput) => void;
  deleteJob: (jobId: string) => void;
  setRevisionPortalEnabled: (jobId: string, enabled: boolean) => void;
  rotateRevisionPortalToken: (jobId: string) => string | null;
  /** 작업자가 받은 요청을 기록한다. `completed`면 이미 고친 것으로 보고 바로 1회를 쓴다. */
  recordRevision: (jobId: string, content: string, channel?: RevisionChannel, completed?: boolean) => void;
  /** 확인 대기 요청을 반려하거나, 센 요청을 원문 삭제 없이 되돌린다. 사유는 선택. */
  revertRevision: (jobId: string, revisionId: string, reason?: string) => void;
  /** 작업자가 수정을 마쳤을 때 포함 수정 1회를 쓴다. 남은 횟수가 없으면 도메인 오류를 던진다. */
  completeRevision: (jobId: string, revisionId: string) => void;
  /** 확인 대기 요청을 추가 작업으로 분류한다(횟수를 쓰지 않음). */
  markRevisionExtraScope: (jobId: string, revisionId: string) => void;
  recordPublicRevision: (
    token: string,
    content: string,
    clientLabel?: string,
  ) => { jobId: string; usage: RevisionUsage } | null;
  /**
   * 이 브라우저 저장 모드의 고객 링크에서 착수 전 질문에 답한다(서버 submit_workspace_brief_answers와 같은 규칙).
   * 실제로 적은 개수를 돌려주고, 쓸 수 없는 링크(꺼짐·끝난 일감·없음)면 null. 입력 모양이 틀리면 도메인 오류를 던진다.
   */
  answerPublicBriefQuestions: (token: string, answers: BriefAnswerInput[]) => number | null;
  /** 패키지를 목록에 반영했으면 true. 보관된 패키지이거나 플랜 한도로 새 패키지를 못 넣으면 아무것도 바꾸지 않고 false. */
  savePackage: (template: PackageTemplate) => boolean;
  archivePackage: (packageId: string) => void;
  saveOption: (template: OptionTemplate) => void;
  archiveOption: (optionId: string) => void;
  /** 새 작업공간(일감 0건)에서 업종 예시 패키지로 바꿔 끼운다. 실패하면 화면에 쓸 문구를 throw한다. */
  applyIndustryStarter: (industry: Industry) => void;
  updateJobLinks: (jobId: string, links: JobLink[]) => void;
  createAddon: (jobId: string, input: Omit<CreateAddonInput, "addonId" | "createdAt">) => string;
  confirmAddon: (jobId: string, addonId: string) => void;
  /** 초안은 상태만 바꾸고, 확정본은 금액·원가·마감·할 일 반영분을 되돌린다. */
  cancelAddon: (jobId: string, addonId: string) => void;
  updateSettings: (settings: Partial<AppSettings>) => void;
  resetDemo: () => void;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function clonePackage(template: PackageTemplate): PackageTemplate {
  return { ...template, tasks: template.tasks.map((task) => ({ ...task })) };
}

function cloneOption(template: OptionTemplate): OptionTemplate {
  return {
    ...template,
    taskDeltas: template.taskDeltas.map((delta) =>
      delta.kind === "add" ? { kind: "add", task: { ...delta.task } } : { kind: "remove", taskKey: delta.taskKey },
    ),
  };
}

const CUSTOMER_ANSWER_KEYS = new Set(["customerAnswer", "customerAnsweredAt", "answeredAt"]);

/**
 * 서버본 질문이 이전 것에서 '고객이 링크에서 새로 답한 것'만 달라졌는지.
 * 서버 함수는 아직 답 받지 않은 질문에만 고객 답·답한 시각·답 받은 시각(같은 시각)을 적으므로, 이전 질문은 미답이고
 * 서버본은 새 고객 답이 있으며 답 받은 시각이 고객 답 시각과 같고, 그 세 칸 밖(id·질문 글·메모 등)은 모두 같아야 한다.
 * 서버(jsonb)는 키 순서를 바꿔 돌려주므로 키별로 비교한다.
 */
function isCustomerAnswerOnlyChange(previous: BriefQuestion | undefined, remote: BriefQuestion): boolean {
  if (!previous || previous.answeredAt || !hasNewerCustomerAnswer(remote, previous) || remote.answeredAt !== remote.customerAnsweredAt) return false;
  const before = previous as unknown as Record<string, unknown>;
  const after = remote as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)].filter((key) => !CUSTOMER_ANSWER_KEYS.has(key)));
  return [...keys].every((key) => jsonEqual(before[key], after[key]));
}

/** 비교용 문자열. `previous`를 주면 고객 답만 붙은 질문을 이전 것으로 되돌려, 그 차이는 같다고 본다. */
function stateWithoutRevisionEvidence(state: AppState, previous?: AppState): string {
  const previousJobs = previous ? new Map(previous.jobs.map((job) => [job.id, job])) : undefined;
  return JSON.stringify({
    ...state,
    jobs: state.jobs.map((job) => {
      const previousQuestions = new Map((previousJobs?.get(job.id)?.briefQuestions ?? []).map((question) => [question.id, question]));
      return {
        ...job,
        revisions: [],
        updatedAt: "",
        ...(previousJobs && job.briefQuestions
          ? {
              briefQuestions: job.briefQuestions.map((question) => {
                const before = previousQuestions.get(question.id);
                return isCustomerAnswerOnlyChange(before, question) ? before : question;
              }),
            }
          : {}),
      };
    }),
  });
}

/**
 * 저장 충돌 때 "서버가 바뀐 것이 고객 링크로 새 요청이 붙은 것뿐인가"를 판정한다.
 * 기존 기록이 하나라도 바뀌었으면(다른 기기의 '수정 완료'·반려·추가 작업 분류) 추가만 있는 경우가 아니다.
 * 그런 변경을 '추가만'으로 보면 새 id만 붙이는 경로가 다른 기기의 완료를 오래된 확인 대기로 덮어쓴다.
 * 2026-12-08: 고객이 링크에서 착수 전 질문에 답한 것(그 질문의 고객 답 세 칸만 바뀜, isCustomerAnswerOnlyChange)도 '추가만'으로 본다.
 * 그때 합치기(mergeRemoteRevisionEvidence)는 그 질문의 고객 답 세 칸만 서버 것으로 바꾸고 메모 등은 이 기기 것을 둔다.
 * 그래서 제작자가 같은 질문을 같은 때 바꿨으면 고객 답 칸(customerAnswer·customerAnsweredAt·answeredAt)은 서버 것을, 메모는 제작자 것을 따른다.
 */
export function isPublicRevisionAppendOnly(previous: AppState, remote: AppState): boolean {
  if (stateWithoutRevisionEvidence(remote, previous) !== stateWithoutRevisionEvidence(previous)) return false;
  const previousJobs = new Map(previous.jobs.map((job) => [job.id, job]));
  return remote.jobs.every((remoteJob) => {
    const previousJob = previousJobs.get(remoteJob.id);
    if (!previousJob) return false;
    const remoteById = new Map(remoteJob.revisions.map((revision) => [revision.id, revision]));
    return previousJob.revisions.every((revision) => {
      const remoteRevision = remoteById.get(revision.id);
      return remoteRevision !== undefined && JSON.stringify(remoteRevision) === JSON.stringify(revision);
    });
  });
}

/**
 * 합친 결과가 수정 횟수 규칙을 깨면(포함 한도 초과, 회차 번호 중복) 그 일감 경로를 돌려준다.
 * 두 기기가 서로 다른 요청을 각각 '수정 완료'로 처리하면 필드 단위 합치기는 충돌 없이 둘 다 받아들여
 * 한도를 넘길 수 있다. 원래부터 깨져 있던 기록 때문에 저장이 막히지 않도록 공통 조상(base)과 서버본(remote) 중 가장 나쁜 정도와
 * 비교하고, 초과 횟수나 겹친 회차 수가 그보다 늘어난 경우만 고른다(원래 깨진 일감이라도 새로 늘어난 위반은 막는다).
 * 이 기기 화면은 기준에 넣지 않는다. 엔진은 한도를 넘는 완료나 겹친 회차를 만들지 않으므로, 화면에만 있는 위반은
 * 충돌을 멈출 때 다른 기기 기록을 붙이는 과정에서 생긴 것이고, 그걸 '원래 있던 위반'으로 인정하면 다음 합치기가 그대로 저장한다.
 */
function revisionInvariantConflicts(base: AppState, remote: AppState, merged: AppState): string[] {
  const violations = (job: Job | undefined) => {
    if (!job) return { excess: 0, duplicates: 0 };
    const live = job.revisions.filter((revision) => !revision.revertedAt && revision.usage === "used");
    const sequences = live.map((revision) => revision.sequence).filter((value): value is number => typeof value === "number");
    return { excess: Math.max(0, live.length - job.revisionLimit), duplicates: sequences.length - new Set(sequences).size };
  };
  const byId = (state: AppState) => new Map(state.jobs.map((job) => [job.id, job]));
  const inputs = [byId(base), byId(remote)];
  return merged.jobs
    .filter((job) => {
      const after = violations(job);
      const before = inputs.map((jobs) => violations(jobs.get(job.id)));
      return after.excess > Math.max(...before.map((item) => item.excess))
        || after.duplicates > Math.max(...before.map((item) => item.duplicates));
    })
    .map((job) => `workspace.jobs[${job.id}].revisions`);
}

const HOSTED_DRAFT_SCHEMA_VERSION = 1;
const HOSTED_DRAFT_SUFFIX = ":hosted-draft";

export type HostedDraftRecord = {
  schemaVersion: typeof HOSTED_DRAFT_SCHEMA_VERSION;
  baseVersion: number;
  baseState: AppState;
  updatedAt: string;
  failure?: string;
};

export type WorkspaceMergeResult = {
  state: AppState;
  conflicts: string[];
};

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** `target` 질문의 고객 답 세 칸을 `source`와 똑같이 맞춘다(`source`에 없는 칸은 지운다). 나머지 칸은 `target` 것. */
function withCustomerAnswerFieldsOf(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const next = { ...target };
  for (const key of CUSTOMER_ANSWER_KEYS) {
    if (source[key] === undefined) delete next[key];
    else next[key] = source[key];
  }
  return next;
}

function isKeyedArray(value: unknown[]): value is Array<Record<string, unknown> & { id: string }> {
  return value.every((item) => isRecord(item) && typeof item.id === "string");
}

function mergeWorkspaceValue(
  base: unknown,
  local: unknown,
  remote: unknown,
  path: string,
): { value: unknown; conflicts: string[] } {
  // 누적 생성 카운터는 "값"이 아니라 "각자 몇 건 만들었는가"의 합이다.
  // 두 기기가 같은 시점에서 한 건씩 만들면 둘 다 base+1이 되는데, 값이 같다고 그대로 채택하면
  // 일감은 두 건 늘고 카운터는 한 건만 늘어 무료 한도를 계속 넘길 수 있다.
  // 동등성 단축보다 먼저 처리해야 하므로 맨 위에 둔다.
  if (path.endsWith(".jobsCreatedTotal")) {
    const baseCount = typeof base === "number" ? base : 0;
    const localCount = typeof local === "number" ? local : baseCount;
    const remoteCount = typeof remote === "number" ? remote : baseCount;
    const summed = localCount + remoteCount - baseCount;
    // 어떤 경우에도 뒤로 가지 않는다.
    return { value: Math.max(summed, localCount, remoteCount, 0), conflicts: [] };
  }

  if (jsonEqual(local, remote)) return { value: local, conflicts: [] };
  if (jsonEqual(local, base)) return { value: remote, conflicts: [] };
  if (jsonEqual(remote, base)) return { value: local, conflicts: [] };

  if (path.endsWith(".updatedAt") && typeof local === "string" && typeof remote === "string") {
    return { value: local > remote ? local : remote, conflicts: [] };
  }

  // 일감의 시작 안내 보낸 시각·완료 시각은 두 기기가 따로 남겨도 먼저 것을 남긴다(할 일·수정 요청의 완료 시각은 그대로 충돌).
  if (/^workspace\.jobs\[[^\]]+\]\.(?:startSharedAt|completedAt)$/.test(path) && typeof local === "string" && typeof remote === "string") {
    return { value: local < remote ? local : remote, conflicts: [] };
  }

  // 새 답을 본 시각은 제작자만 적는 값이다. 두 기기가 따로 적었으면 늦은 값을 남긴다(서버 고객 답 함수는 이 칸을 쓰지 않는다).
  if (/\.briefQuestions\[[^\]]+\]\.customerAnswerSeenAt$/.test(path) && typeof local === "string" && typeof remote === "string") {
    return { value: local > remote ? local : remote, conflicts: [] };
  }

  // 서버본에 공통 조상(base)보다 새 고객 링크 답이 붙은 착수 전 질문. 고객 답 세 칸(customerAnswer·customerAnsweredAt·answeredAt)만 따로 정하고
  // 메모 등 나머지는 보통대로 합친다. 그래서 제작자가 같은 때 '답 받음'을 눌러도 충돌로 멈추지 않는다.
  // - 서버 답이 이 기기 답보다 새것(이 기기에 답이 없거나 더 옛 답)이면 세 칸은 서버 것('추가만' 경로의 mergeRemoteRevisionEvidence와 같은 규칙).
  // - 이 기기도 같은 답을 이미 받았으면(같은 customerAnsweredAt, '답 지우기'로 지운 답 포함) 세 칸은 이 기기 것: 제작자가 푼 '답 받음'·지운 답을 되살리지 않는다.
  // 공통 조상과 다른 쪽에도 세 칸을 고른 쪽 것으로 맞춰 두므로 다시 들어와도 이 갈래를 타지 않는다.
  if (
    /^workspace\.jobs\[[^\]]+\]\.briefQuestions\[[^\]]+\]$/.test(path)
    && isRecord(base) && isRecord(local) && isRecord(remote)
    && hasNewerCustomerAnswer(remote, base)
  ) {
    return hasNewerCustomerAnswer(remote, local)
      ? mergeWorkspaceValue(withCustomerAnswerFrom(base, remote), withCustomerAnswerFrom(local, remote), remote, path)
      : mergeWorkspaceValue(withCustomerAnswerFieldsOf(base, local), local, withCustomerAnswerFieldsOf(remote, local), path);
  }

  if (Array.isArray(local) && Array.isArray(remote) && Array.isArray(base)) {
    if (isKeyedArray(local) && isKeyedArray(remote) && isKeyedArray(base)) {
      const baseById = new Map(base.map((item) => [item.id, item]));
      const localById = new Map(local.map((item) => [item.id, item]));
      const remoteById = new Map(remote.map((item) => [item.id, item]));
      const orderedIds = [...new Set([
        ...local.map((item) => item.id),
        ...remote.map((item) => item.id),
        ...base.map((item) => item.id),
      ])];
      const conflicts: string[] = [];
      const value: unknown[] = [];
      for (const id of orderedIds) {
        const merged = mergeWorkspaceValue(
          baseById.get(id),
          localById.get(id),
          remoteById.get(id),
          `${path}[${id}]`,
        );
        conflicts.push(...merged.conflicts);
        if (merged.value !== undefined) value.push(merged.value);
      }
      return { value, conflicts };
    }
    return { value: local, conflicts: [path] };
  }

  if (isRecord(local) && isRecord(remote) && (isRecord(base) || base === undefined)) {
    const baseRecord = isRecord(base) ? base : {};
    const keys = new Set([...Object.keys(baseRecord), ...Object.keys(local), ...Object.keys(remote)]);
    const conflicts: string[] = [];
    const value: Record<string, unknown> = {};
    for (const key of keys) {
      const merged = mergeWorkspaceValue(
        baseRecord[key],
        local[key],
        remote[key],
        path ? `${path}.${key}` : key,
      );
      conflicts.push(...merged.conflicts);
      if (merged.value !== undefined) value[key] = merged.value;
    }
    return { value, conflicts };
  }

  return { value: local, conflicts: [path] };
}

/** Three-way merge for disjoint owner edits. True same-field conflicts keep the local value and are never auto-saved. */
export function mergeConcurrentWorkspaceState(
  base: AppState,
  local: AppState,
  remote: AppState,
): WorkspaceMergeResult {
  const merged = mergeWorkspaceValue(base, local, remote, "workspace");
  const state = merged.value as AppState;
  return {
    state,
    conflicts: [...new Set([...merged.conflicts, ...revisionInvariantConflicts(base, remote, state)])],
  };
}

/**
 * 저장이 버전 충돌로 거부됐을 때 서버본과 이 기기 저장본을 합친다.
 * 고객 링크로 새 요청만 붙었으면 새 기록만 붙이고, 아니면 3갈래로 합친다.
 * 다른 기기가 '수정 완료로 기록'한 수동 기록도 새 id라서 '추가만'으로 보이므로, 어느 경로든 수정 횟수 규칙을 다시 검사한다.
 */
export function resolveHostedSaveConflict(previous: AppState, local: AppState, remote: AppState): WorkspaceMergeResult {
  if (!isPublicRevisionAppendOnly(previous, remote)) return mergeConcurrentWorkspaceState(previous, local, remote);
  const state = mergeRemoteRevisionEvidence(local, remote);
  return { state, conflicts: revisionInvariantConflicts(previous, remote, state) };
}

/** A queued owner snapshot may be old, but immutable public revision evidence must never be removed. */
export function preserveQueuedRevisionEvidence(
  queued: AppState,
  visible: AppState,
  lastSynced: AppState | null,
): AppState {
  const withSyncedEvidence = lastSynced
    ? mergeRemoteRevisionEvidence(queued, lastSynced)
    : queued;
  return mergeRemoteRevisionEvidence(withSyncedEvidence, visible);
}

export function hostedDraftKey(ownerId: string): string {
  return `${storageKeyForUser(ownerId)}${HOSTED_DRAFT_SUFFIX}`;
}

export function readHostedDraft(ownerId: string, storage: Storage = window.localStorage): HostedDraftRecord | null {
  try {
    const parsed = JSON.parse(storage.getItem(hostedDraftKey(ownerId)) ?? "null") as Partial<HostedDraftRecord> | null;
    if (
      !parsed
      || parsed.schemaVersion !== HOSTED_DRAFT_SCHEMA_VERSION
      || !Number.isInteger(parsed.baseVersion)
      || parsed.baseVersion! < 0
      || !parsed.baseState
      || !Array.isArray((parsed.baseState as Partial<AppState>).jobs)
    ) return null;
    // baseState는 3방향 병합의 공통 조상이다. 누적 카운터가 비어 있으면
    // 병합식(local + remote - base)이 base를 0으로 보고 카운터를 두 배로 부풀린다.
    return { ...parsed, baseState: normalizeAppState(parsed.baseState) } as HostedDraftRecord;
  } catch {
    return null;
  }
}

export function writeHostedDraft(
  ownerId: string,
  state: AppState,
  baseVersion: number,
  baseState: AppState,
  failure?: string,
  storage: Storage = window.localStorage,
): void {
  saveState(state, storage, storageKeyForUser(ownerId));
  const record: HostedDraftRecord = {
    schemaVersion: HOSTED_DRAFT_SCHEMA_VERSION,
    baseVersion,
    baseState,
    updatedAt: new Date().toISOString(),
    ...(failure ? { failure } : {}),
  };
  storage.setItem(hostedDraftKey(ownerId), JSON.stringify(record));
}

export function clearHostedDraft(ownerId: string, storage: Storage = window.localStorage): void {
  storage.removeItem(hostedDraftKey(ownerId));
}

/**
 * 저장 실패 안내. 한도 초과는 다시 시도해도 결과가 같으니 재시도를 권하면 안 된다.
 * 대신 지금 실제로 통하는 길(초대 코드·요금제)을 알려준다.
 */
function saveFailureMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  if (error instanceof Error && error.name === "HostedPlanLimitError") {
    return `${message} 이 기기의 편집은 그대로 남아 있어요. 베타 이용 코드가 있다면 설정에서 넣어주세요.`;
  }
  return `${message} 이 기기의 편집은 보존됐고 새로고침하면 자동 재시도해요.`;
}

/**
 * 시간이 흘러 화면이 달라지는 지점.
 * 날짜는 반드시 로컬 기준이어야 한다. UTC로 재면 KST에서는 오전 9시에야 날짜가 넘어가서
 * 자정을 넘긴 뒤 아홉 시간 동안 D-day와 오늘 할 일이 어제 값으로 남는다.
 * 브리핑은 시각을 넘기는 순간에만 달라지므로 분이 아니라 "넘겼는지"만 넣는다.
 */
function timeSignalOf(at: Date, access: PlanAccess, settings: AppSettings): string {
  const localDate = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  const localTime = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const digestDue = settings.morningDigestEnabled && localTime >= settings.morningDigestTime;
  return `${localDate}|${access.plan}|${access.source}|${access.remainingDays}|${digestDue}`;
}

/** 동시 진행 한도 때문에 완료한 일감을 다시 진행할 수 없을 때 보여 주는 안내. */
export const REOPEN_LIMIT_MESSAGE = "동시에 진행할 수 있는 일감 수에 닿아서 다시 진행할 수 없어요. 진행 중인 일감 하나를 완료한 뒤 다시 눌러 주세요.";

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const boundary = useMemo(() => getHostedRuntimeBoundary(), []);
  const hostedRequested = boundary.requestedMode === "hosted";
  /**
   * hosted에서는 서버 구독이 권한의 근거다. 화면이 서버보다 후하면
   * 사용자는 만들 수 있다고 믿고 만든 뒤 저장에서 거부당한다.
   * 로컬 모드는 서버가 없으므로 브라우저 상태로만 판단한다.
   */
  const [hostedSubscription, setHostedSubscription] = useState<HostedSubscription | null>(null);
  const hostedConfigurationError = hostedRequested && !boundary.configured;
  const [state, setState] = useState<AppState>(() => createSeedState());
  /**
   * 만료·마감 계산의 기준 시각.
   * 저장 상태가 바뀔 때만 다시 계산하면 탭을 열어둔 사용자는 체험이 끝나도 Pro로 남고,
   * 자정을 넘겨도 D-day가 그대로였다. 1분마다, 그리고 탭이 다시 보일 때 확인한다.
   *
   * 다만 확인과 갱신은 다르다. 매분 상태를 바꾸면 앱 전체가 매분 다시 그려진다.
   * 화면에 보이는 것이 실제로 달라졌을 때(날짜가 넘어갔거나 플랜이 바뀌었을 때)만 갱신한다.
   */
  const [now, setNow] = useState(() => Date.now());
  /** 로컬 모드에서 직전 저장이 실패했는지. 실패했으면 다음 편집은 화면 상태에서 이어 간다. */
  const localSaveFailedRef = useRef(false);
  const timeSignalRef = useRef<() => string>(() => "");
  const lastTimeSignalRef = useRef<string | null>(null);
  useEffect(() => {
    const tick = () => {
      const signal = timeSignalRef.current();
      if (signal === lastTimeSignalRef.current) return;
      lastTimeSignalRef.current = signal;
      setNow(Date.now());
    };
    const timer = window.setInterval(tick, 60_000);
    // 백그라운드 탭은 타이머가 느려지므로 돌아온 순간 즉시 맞춘다.
    window.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);

  /**
   * 실제로 적용되는 플랜. 7일 체험이나 베타 코드가 살아 있으면 Pro로 올라가고,
   * 만료되면 조용히 기본 플랜으로 돌아온다.
   */
  const resolveAccessAt = useCallback(
    (at: string): PlanAccess => {
      if (hostedRequested) {
        // 서버가 아직 대답하지 않았으면 가장 보수적으로 본다.
        // 후하게 잡았다가 저장에서 거부당하는 것보다 잠깐 좁게 보이는 편이 낫다.
        if (!hostedSubscription) {
          return resolvePlanAccess({ basePlan: "free", now: at });
        }
        return resolvePlanAccess({
          basePlan: hostedSubscription.plan,
          // 체험·베타 기간도 서버가 준 값만 쓴다. 브라우저 값은 위조할 수 있다.
          trialStartedAt: null,
          betaAccess: hostedSubscription.betaEndsAt
            ? { code: "server", grantedAt: at, expiresAt: hostedSubscription.betaEndsAt }
            : null,
          now: at,
        });
      }

      return resolvePlanAccess({
        basePlan: "free",
        trialStartedAt: state.trialStartedAt ?? null,
        betaAccess: state.betaAccess ?? null,
        now: at,
      });
    },
    [hostedRequested, hostedSubscription, state.trialStartedAt, state.betaAccess],
  );

  const [planAccess, planAccessAt] = useMemo(
    // now는 "다시 계산하라"는 신호로만 쓰고, 값은 계산 시점의 실제 시각을 쓴다.
    // 틱 값을 그대로 넣으면 최대 1분 뒤처진 시각으로 남은 일수를 재게 된다.
    () => {
      const at = new Date();
      return [resolveAccessAt(at.toISOString()), at] as const;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- now는 주기적 재계산 트리거다
    [resolveAccessAt, now],
  );
  /**
   * 틱이 값을 바꿔야 하는지 판단하는 기준.
   * 기준은 반드시 "지금 화면에 그려진 값"이어야 한다. 한 번만 잡아두면
   * hydration 이전 값에 굳어 버리고, 그게 만료 후 값과 같으면 틱이 영원히 안 뛴다.
   */
  useEffect(() => {
    timeSignalRef.current = () => {
      const at = new Date();
      return timeSignalOf(at, resolveAccessAt(at.toISOString()), state.settings);
    };
    lastTimeSignalRef.current = timeSignalOf(planAccessAt, planAccess, state.settings);
  });

  const plan = planAccess.plan;
  const basePlan = planAccess.basePlan;
  const [hydrated, setHydrated] = useState(hostedConfigurationError);
  const [authStatus, setAuthStatus] = useState<WorkspaceContextValue["authStatus"]>(
    hostedRequested ? (hostedConfigurationError ? "configuration_error" : "loading") : "local",
  );
  const [authError, setAuthError] = useState<string | null>(
    hostedConfigurationError
      ? "로그인 모드 환경값이 빠졌어요. Supabase URL과 anon key를 연결해주세요."
      : null,
  );
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<WorkspaceContextValue["saveStatus"]>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [realtimeStatus, setRealtimeStatus] = useState<WorkspaceContextValue["realtimeStatus"]>(
    hostedRequested ? "idle" : "local",
  );
  const [realtimeError, setRealtimeError] = useState<string | null>(null);
  const [recoveryPending, setRecoveryPending] = useState(false);
  const stateRef = useRef(state);
  const hostedClientRef = useRef<SupabaseClient | null>(null);
  const hostedOwnerRef = useRef<string | null>(null);
  const hostedSessionGenerationRef = useRef(0);
  const remoteVersionRef = useRef(0);
  const lastSyncedStateRef = useRef<AppState | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveFailureRef = useRef<unknown>(null);
  const saveSequenceRef = useRef(0);
  const hostedConflictRef = useRef<string | null>(null);

  const setCurrentState = useCallback((next: AppState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const persistHostedState = useCallback((next: AppState) => {
    const client = hostedClientRef.current;
    const ownerId = hostedOwnerRef.current;
    const generation = hostedSessionGenerationRef.current;
    const isStaleSession = () => hostedOwnerRef.current !== ownerId
      || hostedSessionGenerationRef.current !== generation;
    if (!client || !ownerId) {
      setSaveStatus("error");
      setSaveError("로그인 세션이 없어 저장하지 못했어요.");
      return;
    }

    const existingDraft = readHostedDraft(ownerId);
    writeHostedDraft(
      ownerId,
      next,
      existingDraft?.baseVersion ?? remoteVersionRef.current,
      existingDraft?.baseState ?? lastSyncedStateRef.current ?? next,
      hostedConflictRef.current ?? undefined,
    );
    if (hostedConflictRef.current) {
      setSaveStatus("error");
      setSaveError(hostedConflictRef.current);
      return;
    }

    const sequence = ++saveSequenceRef.current;
    setSaveStatus("saving");
    setSaveError(null);

    const operation = saveChainRef.current.then(async () => {
      if (isStaleSession()) return;
      if (hostedConflictRef.current) throw new Error(hostedConflictRef.current);
      // 큐에서 기다리는 동안 앞선 저장이 다른 기기의 변경(예: '수정 완료')을 합쳐 화면에 반영했을 수 있다.
      // 넣을 때 찍어 둔 `next`를 그대로 보내면 그 변경을 되돌리므로, 지금 화면 상태(`next`와 그 뒤 편집 포함)를 보낸다.
      const snapshot = stateRef.current;
      let stateToSave = preserveQueuedRevisionEvidence(
        snapshot,
        stateRef.current,
        lastSyncedStateRef.current,
      );
      try {
        const saved = await saveHostedWorkspace(client, stateToSave, remoteVersionRef.current);
        if (isStaleSession()) return;
        remoteVersionRef.current = saved.documentVersion;
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "HostedWorkspaceConflictError") throw error;
        const remote = await loadHostedWorkspace(client, ownerId);
        if (isStaleSession()) return;
        const previous = lastSyncedStateRef.current;
        if (!remote || !previous) throw error;

        const merged = resolveHostedSaveConflict(previous, stateToSave, remote.state);
        // 서버 응답을 기다리는 동안 이 기기에 새로 생긴 기록(예: '수정 완료로 기록')도 붙인다.
        // 붙인 뒤의 최종본을 다시 검사해야 그 기록이 수정 횟수 검사를 건너뛰지 않는다.
        const latestLocal = stateRef.current;
        const finalState = preserveQueuedRevisionEvidence(merged.state, latestLocal, remote.state);
        const conflicts = merged.conflicts.length
          ? merged.conflicts
          : revisionInvariantConflicts(previous, remote.state, finalState);
        if (conflicts.length) {
          const message = "다른 기기와 같은 항목을 수정해 자동 병합을 멈췄어요. 이 기기의 편집은 보존됐으며 새로고침해 다시 시도할 수 있어요.";
          hostedConflictRef.current = message;
          remoteVersionRef.current = remote.documentVersion;
          lastSyncedStateRef.current = remote.state;
          const visible = preserveQueuedRevisionEvidence(stateRef.current, stateRef.current, remote.state);
          setCurrentState(visible);
          const draft = readHostedDraft(ownerId);
          writeHostedDraft(
            ownerId,
            visible,
            draft?.baseVersion ?? remote.documentVersion,
            draft?.baseState ?? previous,
            message,
          );
          throw new Error(message);
        }
        stateToSave = finalState;
        // 버전 기준은 재시도 저장이 성공한 뒤에만 올린다. 먼저 올렸다가 저장이 실패하면, 다음 큐 저장이
        // 서버본을 합치지 않은 화면을 새 버전으로 보내 다른 기기 변경을 덮어쓴다.
        const saved = await saveHostedWorkspace(client, stateToSave, remote.documentVersion);
        if (isStaleSession()) return;
        remoteVersionRef.current = saved.documentVersion;
      }

      if (isStaleSession()) return;
      // 문서 저장이 성공한 순간부터 그 내용이 서버 기준이다. 링크 동기화가 실패하더라도 다음 큐 저장이
      // 이 기준 위에서 출발해야, 합쳐 넣은 다른 기기 변경(예: '수정 완료')을 되돌리지 않는다.
      lastSyncedStateRef.current = stateToSave;
      const rebasedVisible = mergeConcurrentWorkspaceState(snapshot, stateRef.current, stateToSave);
      if (rebasedVisible.conflicts.length) {
        const message = "저장 대기 중 다른 기기와 같은 항목이 바뀌어 후속 편집 자동 저장을 멈췄어요. 이 기기의 편집은 보존됐어요.";
        hostedConflictRef.current = message;
        const visible = preserveQueuedRevisionEvidence(stateRef.current, stateRef.current, stateToSave);
        setCurrentState(visible);
        saveState(visible, undefined, storageKeyForUser(ownerId));
        throw new Error(message);
      }

      const visible = rebasedVisible.state;
      if (!jsonEqual(visible, stateRef.current)) setCurrentState(visible);
      saveState(visible, undefined, storageKeyForUser(ownerId));
      await syncHostedRevisionPortals(client, stateToSave.jobs);
      if (isStaleSession()) return;
      hostedConflictRef.current = null;
      saveFailureRef.current = null;
      void saveNativeOfflineSnapshot(ownerId, stateToSave, new Date().toISOString()).catch(() => undefined);
      if (sequence === saveSequenceRef.current) {
        clearHostedDraft(ownerId);
        setSaveStatus("saved");
      } else {
        // 링크 동기화를 기다리는 사이 새 편집이 있었을 수 있어 그 시점 화면을 남긴다.
        writeHostedDraft(ownerId, stateRef.current, remoteVersionRef.current, stateToSave);
      }
    });

    saveChainRef.current = operation.catch((error: unknown) => {
      if (isStaleSession()) return;
      saveFailureRef.current = error;
      const draft = readHostedDraft(ownerId);
      const message = error instanceof Error ? error.message : "저장 중 알 수 없는 오류가 발생했어요.";
      writeHostedDraft(
        ownerId,
        stateRef.current,
        draft?.baseVersion ?? remoteVersionRef.current,
        draft?.baseState ?? lastSyncedStateRef.current ?? stateRef.current,
        message,
      );
      if (sequence !== saveSequenceRef.current) return;
      setSaveStatus("error");
      setSaveError(saveFailureMessage(error, "저장 중 알 수 없는 오류가 발생했어요."));
    });
  }, [setCurrentState]);

  useEffect(() => {
    registerIlgamcheckServiceWorker().catch(() => undefined);

    if (hostedRequested) {
      if (!boundary.configured) {
        return;
      }

      const client = getSupabaseBrowserClient();
      if (!client) {
        const timer = window.setTimeout(() => {
          setAuthStatus("configuration_error");
          setAuthError("Supabase 브라우저 클라이언트를 시작하지 못했어요.");
          setHydrated(true);
        }, 0);
        return () => window.clearTimeout(timer);
      }

      hostedClientRef.current = client;
      let cancelled = false;
      let activation = 0;
      let channel: ReturnType<SupabaseClient["channel"]> | null = null;
      let activeSessionIdentity: string | null | undefined;
      let refreshActiveWorkspace: (() => Promise<void>) | null = null;
      let stopResume: (() => void) | null = null;

      const invalidateSession = () => {
        // Close the write gate synchronously, before React renders or any
        // channel/secure-storage/sign-out promise settles (including A → B → A).
        activation += 1;
        hostedSessionGenerationRef.current += 1;
        hostedOwnerRef.current = null;
        remoteVersionRef.current = 0;
        lastSyncedStateRef.current = null;
        hostedConflictRef.current = null;
        saveFailureRef.current = null;
        refreshActiveWorkspace = null;
        setCurrentState(createSeedState());
        setUserEmail(null);
        setUserId(null);
        setHostedSubscription(null);
        setHydrated(false);
        setAuthStatus("loading");
        setSaveError(null);
        setRealtimeStatus("idle");
        setRealtimeError(null);
        return activation;
      };
      const activateSession = async (session: Session | null, currentActivation: number) => {
        if (cancelled || currentActivation !== activation) return;
        refreshActiveWorkspace = null;
        if (channel) {
          const previousChannel = channel;
          channel = null;
          await client.removeChannel(previousChannel);
        }
        if (cancelled || currentActivation !== activation) return;
        if (nativePlatform() !== "web" && session?.user) {
          try {
            await validateNativeSessionOwner(session.user.id);
          } catch {
            if (cancelled || currentActivation !== activation) return;
            activeSessionIdentity = null;
            await client.auth.signOut({ scope: "local" }).catch(() => undefined);
            if (cancelled || currentActivation !== activation) return;
            hostedOwnerRef.current = null;
            setCurrentState(createSeedState());
            setAuthStatus("signed_out");
            setAuthError("본인 확인 계정이 달라 연결을 중단했어요. 기존 Google 계정으로 다시 로그인해주세요.");
            setHydrated(true);
            return;
          }
          if (cancelled || currentActivation !== activation) return;
        }
        if (nativePlatform() !== "web") {
          void initializeNativePush(session?.user.id ?? null).catch(() => undefined);
        }

        if (!session?.user) {
          hostedOwnerRef.current = null;
          remoteVersionRef.current = 0;
          lastSyncedStateRef.current = null;
          setCurrentState(createSeedState());
          setUserEmail(null);
          setUserId(null);
          setAuthStatus("signed_out");
          setAuthError(null);
          setRealtimeStatus("idle");
          setRealtimeError(null);
          setHydrated(true);
          return;
        }

        setHydrated(false);
        setAuthStatus("loading");
        setAuthError(null);
        setRealtimeStatus("connecting");
        setRealtimeError(null);
        hostedOwnerRef.current = session.user.id;
        hostedConflictRef.current = null;
        saveFailureRef.current = null;
        setUserEmail(session.user.email ?? null);
        setUserId(session.user.id);
        const isStaleActivation = () => (
          cancelled
          || currentActivation !== activation
          || hostedOwnerRef.current !== session.user.id
        );

        try {
          // 무엇을 저장할 수 있는지 결정하는 값이라 작업공간보다 먼저 읽는다.
          // 실패해도 로그인을 막지는 않는다 — 그때는 가장 보수적인 무료로 남는다.
          try {
            const subscription = await loadHostedSubscription(client, session.user.id);
            if (!isStaleActivation()) setHostedSubscription(subscription);
          } catch {
            if (!isStaleActivation()) setHostedSubscription(null);
          }

          const cacheKey = storageKeyForUser(session.user.id);
          const cached = prepareStateForHosted(loadState(undefined, undefined, cacheKey));
          const draft = readHostedDraft(session.user.id);
          let remote = await loadHostedWorkspace(client, session.user.id);
          if (isStaleActivation()) return;

          if (!remote) {
            try {
              if (isStaleActivation()) return;
              const saved = await saveHostedWorkspace(client, cached, 0);
              if (isStaleActivation()) return;
              await syncHostedRevisionPortals(client, cached.jobs);
              if (isStaleActivation()) return;
              remote = { state: cached, documentVersion: saved.documentVersion, updatedAt: saved.updatedAt };
              clearHostedDraft(session.user.id);
            } catch (error) {
              if (isStaleActivation()) return;
              const message = error instanceof Error ? error.message : "서버에 첫 저장을 하지 못했어요.";
              writeHostedDraft(session.user.id, cached, draft?.baseVersion ?? 0, draft?.baseState ?? cached, message);
              remoteVersionRef.current = 0;
              lastSyncedStateRef.current = null;
              setCurrentState(cached);
              setSaveStatus("error");
              setSaveError(saveFailureMessage(error, "서버에 첫 저장을 하지 못했어요."));
              setAuthStatus("signed_in");
              setHydrated(true);
              return;
            }
          }
          if (isStaleActivation()) return;

          let visibleState = remote.state;
          let recoveryError: string | null = null;

          if (draft) {
            let recoveredState: AppState | null = null;
            if (draft.baseVersion === remote.documentVersion) {
              recoveredState = preserveQueuedRevisionEvidence(cached, cached, remote.state);
            } else {
              const merged = mergeConcurrentWorkspaceState(draft.baseState, cached, remote.state);
              if (merged.conflicts.length) {
                recoveryError = "다른 기기와 같은 항목을 수정해 자동 복구를 멈췄어요. 이 기기의 편집은 그대로 보존됐어요.";
                hostedConflictRef.current = recoveryError;
              } else {
                recoveredState = preserveQueuedRevisionEvidence(merged.state, cached, remote.state);
              }
            }

            if (recoveredState && !jsonEqual(recoveredState, remote.state)) {
              try {
                if (isStaleActivation()) return;
                const saved = await saveHostedWorkspace(client, recoveredState, remote.documentVersion);
                if (isStaleActivation()) return;
                await syncHostedRevisionPortals(client, recoveredState.jobs);
                if (isStaleActivation()) return;
                remote = {
                  state: recoveredState,
                  documentVersion: saved.documentVersion,
                  updatedAt: saved.updatedAt,
                };
                visibleState = recoveredState;
                clearHostedDraft(session.user.id);
              } catch (error) {
                if (isStaleActivation()) return;
                recoveryError = saveFailureMessage(error, "보존된 편집을 다시 저장하지 못했어요.");
              }
            } else if (recoveredState) {
              // The document may already contain the local edit while the
              // follow-up portal-hash synchronization failed. Repair that
              // second phase before declaring the preserved draft recovered.
              try {
                if (isStaleActivation()) return;
                await syncHostedRevisionPortals(client, remote.state.jobs);
                if (isStaleActivation()) return;
                clearHostedDraft(session.user.id);
                visibleState = remote.state;
              } catch (error) {
                if (isStaleActivation()) return;
                recoveryError = error instanceof Error
                  ? error.message
                  : "고객 수정 링크에 다시 반영하지 못했어요. 새로고침하면 다시 시도해요.";
              }
            }

            if (recoveryError) {
              visibleState = preserveQueuedRevisionEvidence(cached, cached, remote.state);
              writeHostedDraft(
                session.user.id,
                visibleState,
                draft.baseVersion,
                draft.baseState,
                recoveryError,
              );
            }
          }

          remoteVersionRef.current = remote.documentVersion;
          lastSyncedStateRef.current = remote.state;
          void saveNativeOfflineSnapshot(session.user.id, remote.state, remote.updatedAt).catch(() => undefined);
          setCurrentState(visibleState);
          saveState(visibleState, undefined, cacheKey);
          setSaveStatus(recoveryError ? "error" : "saved");
          setSaveError(recoveryError
            ? recoveryError
            : null);
          setAuthStatus("signed_in");
          setHydrated(true);

          let refreshPromise: Promise<void> | null = null;
          let refreshQueued = false;
          const reconcileAfterPendingSaves = async () => {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              if (isStaleActivation()) return;
              const pendingSaves = saveChainRef.current;
              await pendingSaves;
              if (isStaleActivation()) return;
              const sequenceBeforeLoad = saveSequenceRef.current;
              const fresh = await loadHostedWorkspace(client, session.user.id);
              if (isStaleActivation()) return;
              if (
                pendingSaves !== saveChainRef.current
                || sequenceBeforeLoad !== saveSequenceRef.current
              ) continue;
              if (!fresh || fresh.documentVersion <= remoteVersionRef.current) return;

              const draft = readHostedDraft(session.user.id);
              if (draft) {
                const merged = mergeConcurrentWorkspaceState(draft.baseState, stateRef.current, fresh.state);
                remoteVersionRef.current = fresh.documentVersion;
                lastSyncedStateRef.current = fresh.state;
                if (merged.conflicts.length) {
                  const message = "다른 기기와 같은 항목을 수정해 자동 병합을 멈췄어요. 이 기기의 편집은 보존됐어요.";
                  hostedConflictRef.current = message;
                  const visible = preserveQueuedRevisionEvidence(stateRef.current, stateRef.current, fresh.state);
                  setCurrentState(visible);
                  writeHostedDraft(session.user.id, visible, draft.baseVersion, draft.baseState, message);
                  setSaveStatus("error");
                  setSaveError(`${message} 새로고침하면 다시 확인해요.`);
                  return;
                }
                const visible = preserveQueuedRevisionEvidence(merged.state, stateRef.current, fresh.state);
                setCurrentState(visible);
                clearHostedDraft(session.user.id);
                persistHostedState(visible);
                return;
              }
              remoteVersionRef.current = fresh.documentVersion;
              lastSyncedStateRef.current = fresh.state;
              setCurrentState(fresh.state);
              void saveNativeOfflineSnapshot(session.user.id, fresh.state, fresh.updatedAt).catch(() => undefined);
              saveState(fresh.state, undefined, cacheKey);
              return;
            }
          };
          const refreshHostedWorkspace = (): Promise<void> => {
            if (isStaleActivation()) return Promise.resolve();
            if (refreshPromise) {
              refreshQueued = true;
              return refreshPromise;
            }
            refreshPromise = (async () => {
              do {
                refreshQueued = false;
                await reconcileAfterPendingSaves();
              } while (refreshQueued && !isStaleActivation());
            })().catch((error: unknown) => {
              if (isStaleActivation()) return;
              setRealtimeStatus("error");
              setRealtimeError(error instanceof Error
                ? `최신 내용 확인 실패: ${error.message}`
                : "최신 내용을 확인하지 못했어요. 연결 후 다시 확인해주세요.");
            }).finally(() => { refreshPromise = null; });
            return refreshPromise;
          };
          refreshActiveWorkspace = refreshHostedWorkspace;

          channel = client
            .channel(`workspace:${session.user.id}`)
            .on(
              "postgres_changes",
              {
                event: "UPDATE",
                schema: "public",
                table: "workspace_documents",
                filter: `owner_id=eq.${session.user.id}`,
              },
              () => {
                void refreshHostedWorkspace();
              },
            )
            .subscribe((status) => {
              if (isStaleActivation()) return;
              if (status === "SUBSCRIBED") {
                setRealtimeStatus("connected");
                setRealtimeError(null);
                return;
              }
              if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
                setRealtimeStatus("error");
                setRealtimeError("실시간 연결이 끊겼어요. 저장은 계속되지만 고객 요청 자동 반영은 새로고침으로 확인해주세요.");
              }
            });
        } catch (error) {
          if (cancelled || currentActivation !== activation) return;
          setAuthStatus(nativePlatform() === "web" ? "configuration_error" : "offline");
          setAuthError(error instanceof Error ? error.message : "작업공간을 시작하지 못했어요.");
          setRealtimeStatus("error");
          setRealtimeError("실시간 연결을 시작하지 못했어요.");
          setHydrated(true);
        }
      };

      const { data: authListener } = client.auth.onAuthStateChange((event, session) => {
        const pendingReauthenticationOwner = window.sessionStorage.getItem(GOOGLE_REAUTH_OWNER_SESSION_KEY);
        if (pendingReauthenticationOwner && session?.user) {
          window.sessionStorage.removeItem(GOOGLE_REAUTH_OWNER_SESSION_KEY);
          if (session.user.id !== pendingReauthenticationOwner) {
            activeSessionIdentity = null;
            const rejectedActivation = invalidateSession();
            queueMicrotask(async () => {
              if (cancelled || rejectedActivation !== activation) return;
              await client.auth.signOut({ scope: "local" }).catch(() => undefined);
              if (cancelled || hostedOwnerRef.current !== null) return;
              setAuthStatus("signed_out");
              setAuthError("본인 확인에 사용한 Google 계정이 기존 계정과 달라 로그아웃했어요. 기존 계정으로 다시 로그인해주세요.");
              setHydrated(true);
            });
            return;
          }
        }
        const identity = session?.user.id ?? null;
        if (event !== "INITIAL_SESSION" && identity === activeSessionIdentity) {
          if (session?.user.email) setUserEmail(session.user.email);
          return;
        }
        activeSessionIdentity = identity;
        const currentActivation = invalidateSession();
        queueMicrotask(() => void activateSession(session, currentActivation));
      });

      if (nativePlatform() !== "web") {
        void initializeNativeAuth().catch((error: unknown) => {
          if (!cancelled) setAuthError(error instanceof Error ? error.message : "앱 로그인을 시작하지 못했어요.");
        });
      }
      void subscribeNativeResume(async () => {
        if (!cancelled) await refreshActiveWorkspace?.();
      }).then((stop) => {
        if (cancelled) stop();
        else stopResume = stop;
      }).catch(() => {
        if (!cancelled) setRealtimeError("앱 복귀 연결을 시작하지 못했어요. 새로고침으로 최신 내용을 확인해주세요.");
      });

      return () => {
        cancelled = true;
        activation += 1;
        refreshActiveWorkspace = null;
        stopResume?.();
        if (nativePlatform() !== "web") void disposeNativePush();
        authListener.subscription.unsubscribe();
        if (channel) void client.removeChannel(channel);
      };
    }

    const hydrationTimer = window.setTimeout(() => {
      setCurrentState(loadState());
      setHydrated(true);
    }, 0);
    const syncOtherTab = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setCurrentState(loadState());
    };
    window.addEventListener("storage", syncOtherTab);
    return () => {
      window.clearTimeout(hydrationTimer);
      window.removeEventListener("storage", syncOtherTab);
    };
  }, [boundary.configured, hostedRequested, persistHostedState, setCurrentState]);

  const signInWithGoogle = useCallback(async (redirectPath = "/today") => {
    const client = hostedClientRef.current;
    if (!client) throw new Error("로그인 설정이 빠져 있어요.");
    const safePath = redirectPath.startsWith("/") && !redirectPath.startsWith("//")
      ? redirectPath
      : "/today";
    const reauthenticating = safePath === GOOGLE_REAUTH_REDIRECT_PATH;
    if (reauthenticating) {
      const ownerId = hostedOwnerRef.current;
      if (!ownerId) throw new Error("본인 확인할 기존 계정을 찾지 못했어요. 다시 로그인해주세요.");
      window.sessionStorage.setItem(GOOGLE_REAUTH_OWNER_SESSION_KEY, ownerId);
    }
    setAuthError(null);
    if (nativePlatform() !== "web") {
      try {
        await startNativeOAuth("google", safePath, reauthenticating ? hostedOwnerRef.current : null);
      } catch (error) {
        if (reauthenticating) window.sessionStorage.removeItem(GOOGLE_REAUTH_OWNER_SESSION_KEY);
        setAuthError(error instanceof Error ? error.message : "앱 로그인을 시작하지 못했어요.");
        throw error;
      }
      return;
    }
    const { error } = await client.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: new URL(safePath, window.location.origin).toString(),
        // 늘 계정 고르는 화면을 띄운다. 구글 계정이 하나만 로그인돼 있으면 고르는 화면 없이 그 계정으로 들어가 버린다.
        queryParams: { prompt: "select_account" },
      },
    });
    if (error) {
      if (reauthenticating) window.sessionStorage.removeItem(GOOGLE_REAUTH_OWNER_SESSION_KEY);
      setAuthError(error.message);
      throw new Error(error.message);
    }
  }, []);

  const signOut = useCallback(async ({ discardUnsaved = false }: { discardUnsaved?: boolean } = {}) => {
    const client = hostedClientRef.current;
    const ownerId = hostedOwnerRef.current;
    if (!client) return;
    await saveChainRef.current.catch(() => undefined);
    if (hostedOwnerRef.current !== ownerId) return;
    if (!discardUnsaved && (saveFailureRef.current || hostedConflictRef.current || (ownerId && readHostedDraft(ownerId)))) {
      setSaveStatus("error");
      const message = "미저장 변경이 있어 로그아웃을 멈췄어요. 다시 저장하거나 '미저장 변경 버리고 로그아웃'을 선택해주세요.";
      setSaveError(message);
      throw Object.assign(new Error(message), { code: "UNSAVED_WORKSPACE" });
    }
    if (hostedOwnerRef.current !== ownerId) return;
    if (nativePlatform() !== "web") {
      await disableNativePush();
      await disposeNativeAuth();
      await clearNativeOfflineSnapshot();
    }
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw new Error(error.message);
    clearPendingStarter();
    if (ownerId) {
      window.localStorage.removeItem(storageKeyForUser(ownerId));
      clearHostedDraft(ownerId);
    }
    const registration = await navigator.serviceWorker?.getRegistration();
    const notifications = await registration?.getNotifications();
    notifications?.forEach((notification) => notification.close());
    if ("clearAppBadge" in navigator) {
      await (navigator as Navigator & { clearAppBadge: () => Promise<void> }).clearAppBadge().catch(() => undefined);
    }
  }, []);

  const deleteAccount = useCallback(async () => {
    if (!hostedRequested) throw new Error("이 기기에 저장하는 모드라 지울 서버 계정이 없어요.");
    const client = hostedClientRef.current;
    const ownerId = hostedOwnerRef.current;
    if (!client || !ownerId) throw new Error("로그인 세션을 다시 확인해주세요.");

    await saveChainRef.current.catch(() => undefined);
    const { data: currentSession } = await client.auth.getSession();
    const session = currentSession.session;
    if (!session || session.user.id !== ownerId) {
      throw new Error("현재 계정 정보를 확인하지 못했어요. 다시 로그인해주세요.");
    }

    const response = await fetch(nativeApiUrl("/api/account/delete"), {
      method: "POST",
      credentials: nativePlatform() === "web" ? "same-origin" : "omit",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
        "X-Ilgamcheck-Delete-Confirm": "DELETE_ACCOUNT",
      },
      body: JSON.stringify({ confirmation: "DELETE_ACCOUNT" }),
    });
    const result = await response.json().catch(() => null) as { message?: unknown } | null;
    if (!response.ok) {
      throw new Error(typeof result?.message === "string" ? result.message : "계정을 삭제하지 못했어요.");
    }
    if (nativePlatform() !== "web") {
      // The server cascades device/outbox deletion. Revoke is no longer possible
      // with this deleted JWT; clear local listeners and OS registration instead.
      await disposeNativeAuth();
      await initializeNativePush(null);
    }

    clearPendingStarter();
    hostedOwnerRef.current = null;
    remoteVersionRef.current = 0;
    lastSyncedStateRef.current = null;
    hostedConflictRef.current = null;
    saveFailureRef.current = null;
    window.localStorage.removeItem(storageKeyForUser(ownerId));
    await clearNativeOfflineSnapshot().catch(() => undefined);
    clearHostedDraft(ownerId);

    const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
    const notifications = await registration?.getNotifications().catch(() => undefined);
    notifications?.forEach((notification) => notification.close());
    if ("clearAppBadge" in navigator) {
      await (navigator as Navigator & { clearAppBadge: () => Promise<void> }).clearAppBadge().catch(() => undefined);
    }
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);

    setCurrentState(createSeedState());
    setUserEmail(null);
    setUserId(null);
    setAuthStatus("signed_out");
    setAuthError(null);
    setSaveStatus("saved");
    setSaveError(null);
    setRealtimeStatus("idle");
    setRealtimeError(null);
    setHydrated(true);
  }, [hostedRequested, setCurrentState]);

  const resolveHostedDraft = useCallback(async (strategy: "local" | "server") => {
    const client = hostedClientRef.current;
    const ownerId = hostedOwnerRef.current;
    if (!client || !ownerId) return;

    setRecoveryPending(true);
    setSaveStatus("saving");
    setSaveError(null);
    try {
      await saveChainRef.current;
      if (hostedOwnerRef.current !== ownerId) return;
      const draft = readHostedDraft(ownerId);
      const remote = await loadHostedWorkspace(client, ownerId);
      if (hostedOwnerRef.current !== ownerId) return;
      if (!remote) throw new Error("서버 작업공간을 찾지 못했어요.");

      if (strategy === "server") {
        await syncHostedRevisionPortals(client, remote.state.jobs);
        if (hostedOwnerRef.current !== ownerId) return;
        remoteVersionRef.current = remote.documentVersion;
        lastSyncedStateRef.current = remote.state;
        setCurrentState(remote.state);
        saveState(remote.state, undefined, storageKeyForUser(ownerId));
      } else {
        const base = draft?.baseState ?? lastSyncedStateRef.current ?? remote.state;
        const merged = mergeConcurrentWorkspaceState(base, stateRef.current, remote.state);
        const stateToSave = preserveQueuedRevisionEvidence(merged.state, stateRef.current, remote.state);
        // 같은 항목 충돌은 이 기기 편집을 따르지만, 두 기기의 완료를 합쳐 한도를 넘기거나 회차가 겹치는 건 고를 수 없다.
        if (revisionInvariantConflicts(base, remote.state, stateToSave).length) {
          throw new Error("두 기기에서 각각 '수정 완료'를 눌러 포함 수정 횟수를 넘었거나 회차가 겹쳐요. 한쪽 완료를 되돌린 뒤 다시 시도하거나 서버본을 쓰세요.");
        }
        const saved = await saveHostedWorkspace(client, stateToSave, remote.documentVersion);
        if (hostedOwnerRef.current !== ownerId) return;
        await syncHostedRevisionPortals(client, stateToSave.jobs);
        if (hostedOwnerRef.current !== ownerId) return;
        remoteVersionRef.current = saved.documentVersion;
        lastSyncedStateRef.current = stateToSave;
        setCurrentState(stateToSave);
        saveState(stateToSave, undefined, storageKeyForUser(ownerId));
      }

      clearHostedDraft(ownerId);
      hostedConflictRef.current = null;
      saveFailureRef.current = null;
      setSaveStatus("saved");
      setSaveError(null);
    } catch (error) {
      if (hostedOwnerRef.current !== ownerId) return;
      const message = saveFailureMessage(error, "보존된 편집을 복구하지 못했어요.");
      const draft = readHostedDraft(ownerId);
      writeHostedDraft(
        ownerId,
        stateRef.current,
        draft?.baseVersion ?? remoteVersionRef.current,
        draft?.baseState ?? lastSyncedStateRef.current ?? stateRef.current,
        message,
      );
      saveFailureRef.current = error;
      setSaveStatus("error");
      setSaveError(message);
    } finally {
      if (hostedOwnerRef.current === ownerId) setRecoveryPending(false);
    }
  }, [setCurrentState]);

  const commitState = useCallback((mutator: (current: AppState) => AppState) => {
    if (!hostedRequested) {
      const { state: next, saved } = mutateStoredState(
        mutator,
        undefined,
        undefined,
        localSaveFailedRef.current ? stateRef.current : undefined,
      );
      localSaveFailedRef.current = !saved;
      setCurrentState(next);
      // 저장에 실패해도 화면은 갱신한다. 다만 조용히 넘어가면 사용자는 탭을 닫은 뒤에야 잃은 걸 안다.
      if (saved) {
        setSaveStatus("saved");
        setSaveError(null);
      } else {
        setSaveStatus("error");
        setSaveError("이 브라우저에 저장하지 못했어요. 저장 공간이 가득 찼거나 브라우저가 저장을 막고 있어요. 설정에서 JSON으로 내보내 보관해주세요.");
      }
      return next;
    }
    if (authStatus !== "signed_in" || !hostedOwnerRef.current) throw new Error("로그인 뒤에 저장할 수 있어요.");
    const next = mutator(stateRef.current);
    setCurrentState(next);
    persistHostedState(next);
    return next;
  }, [authStatus, hostedRequested, persistHostedState, setCurrentState]);

  useEffect(() => {
    if (!hydrated || (hostedRequested && authStatus !== "signed_in")) return;
    const date = localToday();
    if (stateRef.current.activityDates.includes(date)) return;
    commitState((current) => recordActivityDate(current, date));
  }, [authStatus, commitState, hostedRequested, hydrated]);

  const updateJob = useCallback((jobId: string, updater: (job: Job) => Job) => {
    commitState((previous) => ({
      ...previous,
      jobs: previous.jobs.map((job) => (job.id === jobId ? updater(job) : job)),
    }));
  }, [commitState]);

  const createJob = useCallback(
    (input: CreateJobInput) => {
      let createdJobId = "";
      commitState((current) => {
        const createdTotal = Math.max(current.jobsCreatedTotal ?? 0, 0);
        // 플랜 한도를 넘으면 조용히 no-op한다. UI는 호출 전에 미리 막아 업그레이드 안내를 보여준다.
        if (!canCreateJobFor(plan, current.jobs, createdTotal)) return current;
        const selectedPackage = current.packages.find((item) => item.id === input.packageId);
        if (!selectedPackage) throw new Error("선택한 패키지를 찾을 수 없어요.");
        const selectedOptions = current.options.filter((item) => input.optionIds.includes(item.id));
        const job = composeJob({
          clientLabel: input.clientLabel,
          startDate: input.startDate,
          package: selectedPackage,
          options: selectedOptions,
          revisionPortalToken: createSecurePortalToken(),
          source: input.source,
          // 그 받은 곳의 떼이는 비율을 지금 설정 값으로 남긴다(나중에 설정을 바꿔도 이 일감은 그대로).
          feeRate: feeRateForSource(current.settings.feeRates, input.source),
        });
        createdJobId = job.id;
        return {
          ...current,
          jobs: [job, ...current.jobs],
          // 누적 카운터는 여기서만 올라가고, 어디서도 내려가지 않는다.
          jobsCreatedTotal: createdTotal + 1,
          // 첫 일감을 만든 순간 7일 무제한 체험이 자동으로 시작된다. 두 번째부터는 그대로 둔다.
          trialStartedAt: current.trialStartedAt ?? new Date().toISOString(),
        };
      });
      return createdJobId;
    },
    [commitState, plan],
  );

  const toggleTask = useCallback(
    (jobId: string, taskId: string) => {
      updateJob(jobId, (job) => {
        if (job.status !== "active") return job;
        const task = job.tasks.find((item) => item.id === taskId);
        return task ? updateTaskStatus(job, taskId, task.status === "done" ? "todo" : "done") : job;
      });
    },
    [updateJob],
  );

  const toggleIntake = useCallback(
    (jobId: string, itemId: string) => {
      updateJob(jobId, (job) => (job.status === "active" ? applyIntakeToggle(job, itemId) : job));
    },
    [updateJob],
  );

  const toggleBriefQuestion = useCallback(
    (jobId: string, questionId: string) => {
      updateJob(jobId, (job) => (job.status === "active" ? applyBriefToggle(job, questionId) : job));
    },
    [updateJob],
  );

  const updateBriefNote = useCallback(
    (jobId: string, questionId: string, note: string) => {
      updateJob(jobId, (job) => (job.status === "active" ? applyBriefNote(job, questionId, note) : job));
    },
    [updateJob],
  );

  const clearBriefAnswer = useCallback(
    (jobId: string, questionId: string) => {
      updateJob(jobId, (job) => applyClearBriefAnswer(job, questionId));
    },
    [updateJob],
  );

  const markBriefAnswersSeen = useCallback(
    (jobId: string) => {
      // 화면을 열 때마다 부르므로, 새 답이 없으면 저장을 부르지 않는다.
      const job = stateRef.current.jobs.find((item) => item.id === jobId);
      if (!job || applyBriefAnswersSeen(job) === job) return;
      updateJob(jobId, (current) => applyBriefAnswersSeen(current));
    },
    [updateJob],
  );

  const toggleJobWaiting = useCallback(
    (jobId: string) => {
      updateJob(jobId, (job) => {
        if (job.status !== "active") return job;
        const waiting = job.tasks.find((task) => task.status === "waiting");
        if (waiting) return updateTaskStatus(job, waiting.id, "todo");
        const next = job.tasks.find((task) => task.status === "todo");
        return next ? updateTaskStatus(job, next.id, "waiting") : job;
      });
    },
    [updateJob],
  );

  const completeJob = useCallback(
    (jobId: string) => {
      commitState((current) => {
        const target = current.jobs.find((job) => job.id === jobId);
        if (!target) return current;
        const next = toggleJobCompletion(target);
        // 재진행(완료 → 활성)은 새 활성 일감을 만드는 것과 같으므로 동시 진행 한도를 다시 확인한다.
        // 누적 수는 늘지 않으니 누적 한도로는 막지 않는다.
        if (next.status === "active" && target.status !== "active" && !canActivateJobFor(plan, current.jobs)) {
          // 조용히 무시하면 버튼이 고장 난 것처럼 보인다. 이유를 알려 화면이 안내하게 한다.
          throw new Error(REOPEN_LIMIT_MESSAGE);
        }
        // 완료하면 링크는 상태(completed)로 닫힌다. 켜 둔 값은 남겨서 고객 링크가 '사용할 수 없음' 대신
        // 완료 화면을 보이게 한다(작업자가 끈 링크와 구분). 다시 진행할 때는 지금처럼 꺼진 채로 시작한다.
        const resolved = next.status === "active" && target.status !== "active"
          ? { ...next, revisionPortalEnabled: false }
          : next;
        return {
          ...current,
          jobs: current.jobs.map((job) => (job.id === jobId ? resolved : job)),
        };
      });
    },
    [commitState, plan],
  );

  // 다른 동작은 완료한 일감을 막지만, 받은 곳은 지난달 정리를 고칠 수 있게 완료한 일감에서도 바꾼다.
  // 받은 곳을 고치면 떼이는 비율도 그 받은 곳의 지금 설정 값으로 다시 남긴다(잘못 고른 곳의 수수료가 남지 않게).
  const setJobSource = useCallback((jobId: string, source: OrderSource | undefined) => {
    commitState((current) => ({
      ...current,
      jobs: current.jobs.map((job) => (job.id === jobId
        ? applyJobSource(job, source, undefined, feeRateForSource(current.settings.feeRates, source))
        : job)),
    }));
  }, [commitState]);

  // 복사할 때마다 불린다. 이미 남겼거나 진행 중이 아니면 상태를 다시 만들지 않는다(저장도 안 함).
  const markStartShared = useCallback((jobId: string) => {
    const target = stateRef.current.jobs.find((job) => job.id === jobId);
    if (!target || target.status !== "active" || target.startSharedAt) return;
    updateJob(jobId, (job) => (job.status === "active" ? applyStartShared(job) : job));
  }, [updateJob]);

  // 받은 곳처럼 고객 링크·수정 횟수와 상관없는 정보라 완료한 일감에서도 고친다(지난달 정리의 이름 오타 등).
  const updateJobInfo = useCallback((jobId: string, input: UpdateJobInfoInput) => {
    updateJob(jobId, (job) => (job.status === "archived" ? job : applyJobInfo(job, input)));
  }, [updateJob]);

  const deleteJob = useCallback((jobId: string) => {
    commitState((current) => ({
      ...current,
      jobs: current.jobs.filter((job) => job.id !== jobId),
    }));
  }, [commitState]);

  const setRevisionPortalEnabled = useCallback((jobId: string, enabled: boolean) => {
    updateJob(jobId, (job) => {
      if (job.status !== "active" || job.revisionPortalEnabled === enabled) return job;
      return {
        ...job,
        revisionPortalEnabled: enabled,
        updatedAt: new Date().toISOString(),
      };
    });
  }, [updateJob]);

  const rotateRevisionPortalToken = useCallback((jobId: string) => {
    let rotatedToken: string | null = null;
    updateJob(jobId, (job) => {
      if (job.status !== "active") return job;
      rotatedToken = createSecurePortalToken();
      return {
        ...job,
        revisionPortalToken: rotatedToken,
        updatedAt: new Date().toISOString(),
      };
    });
    return rotatedToken;
  }, [updateJob]);

  const recordRevision = useCallback(
    (jobId: string, content: string, channel: RevisionChannel = "kakao", completed = false) => {
      if (!content.trim()) return;
      updateJob(jobId, (job) =>
        job.status === "active"
          ? appendRevision(job, { source: "manual", channel, body: content, completed }).job
          : job,
      );
    },
    [updateJob],
  );

  const revertRevision = useCallback(
    (jobId: string, revisionId: string, reason?: string) => {
      updateJob(jobId, (job) =>
        job.status === "active" ? applyRevertedRevision(job, revisionId, reason) : job,
      );
    },
    [updateJob],
  );

  // 끝난 일감의 기록은 흔들지 않는다(되돌리기와 같은 조건). 화면 가드만으로는 오래된 탭을 막지 못한다.
  const completeRevision = useCallback(
    (jobId: string, revisionId: string) => {
      updateJob(jobId, (job) =>
        job.status === "active" ? applyCompletedRevision(job, revisionId) : job,
      );
    },
    [updateJob],
  );

  const markRevisionExtraScope = useCallback(
    (jobId: string, revisionId: string) => {
      updateJob(jobId, (job) =>
        job.status === "active" ? applyExtraScopeRevision(job, revisionId) : job,
      );
    },
    [updateJob],
  );

  const recordPublicRevision = useCallback(
    (token: string, content: string, clientLabel?: string) => {
      if (!content.trim()) return null;
      let receipt: { jobId: string; usage: RevisionUsage } | null = null;
      commitState((current) => {
        const job = current.jobs.find(
          (item) =>
            item.status === "active" &&
            item.revisionPortalToken === token &&
            item.revisionPortalEnabled,
        );
        if (!job) return current;
        const recorded = appendRevision(job, {
          source: "public",
          clientLabel,
          body: content,
        });
        receipt = { jobId: job.id, usage: recorded.revision.usage };
        return {
          ...current,
          jobs: current.jobs.map((item) => (item.id === job.id ? recorded.job : item)),
        };
      });
      return receipt;
    },
    [commitState],
  );

  const answerPublicBriefQuestions = useCallback(
    (token: string, answers: BriefAnswerInput[]) => {
      let answered: number | null = null;
      commitState((current) => {
        const job = current.jobs.find(
          (item) =>
            item.status === "active" &&
            item.revisionPortalToken === token &&
            item.revisionPortalEnabled,
        );
        if (!job) return current;
        const result = applyBriefAnswers(job, answers);
        answered = result.answered;
        if (result.job === job) return current;
        return {
          ...current,
          jobs: current.jobs.map((item) => (item.id === job.id ? result.job : item)),
        };
      });
      return answered;
    },
    [commitState],
  );

  const savePackage = useCallback((template: PackageTemplate) => {
    const normalized = clonePackage({ ...template, id: template.id || createDomainId("pkg") });
    // 보관한(목록에 없는) 패키지는 저장해도 목록에 안 보인다. 저장했다고 알리지 않게 거절한다.
    if (normalized.archivedAt) return false;
    let saved = false;
    commitState((current) => {
      const isExisting = current.packages.some((item) => item.id === normalized.id);
      // 새 패키지 추가만 한도로 막는다. 기존 패키지 편집은 항상 허용한다.
      if (!isExisting && !canCreatePackageFor(plan, current.packages)) return current;
      saved = true;
      return {
        ...current,
        packages: isExisting
          ? current.packages.map((item) => (item.id === normalized.id ? normalized : item))
          : [...current.packages, normalized],
      };
    });
    return saved;
  }, [commitState, plan]);

  const archivePackage = useCallback((packageId: string) => {
    commitState((current) => ({
      ...current,
      packages: current.packages.map((item) =>
        item.id === packageId ? { ...item, archivedAt: new Date().toISOString() } : item,
      ),
    }));
  }, [commitState]);

  const saveOption = useCallback((template: OptionTemplate) => {
    const normalized = cloneOption({ ...template, id: template.id || createDomainId("opt") });
    commitState((current) => {
      const isExisting = current.options.some((item) => item.id === normalized.id);
      // 새 옵션 추가만 한도로 막는다. 기존 옵션 편집은 항상 허용한다.
      if (!isExisting && !canCreateOptionFor(plan, current.options)) return current;
      return {
        ...current,
        options: isExisting
          ? current.options.map((item) => (item.id === normalized.id ? normalized : item))
          : [...current.options, normalized],
      };
    });
  }, [commitState, plan]);

  const archiveOption = useCallback((optionId: string) => {
    commitState((current) => ({
      ...current,
      options: current.options.map((item) =>
        item.id === optionId ? { ...item, archivedAt: new Date().toISOString() } : item,
      ),
    }));
  }, [commitState]);

  const applyIndustryStarter = useCallback((industry: Industry) => {
    let failure: Error | null = null;
    commitState((current) => {
      try {
        return { ...current, ...applyIndustryStarterTo(current, industry, PLAN_LIMITS[plan]) };
      } catch (error) {
        failure = error instanceof Error ? error : new Error("예시 패키지를 바꾸지 못했어요.");
        return current;
      }
    });
    if (failure) throw failure;
  }, [commitState, plan]);

  const updateJobLinks = useCallback((jobId: string, links: JobLink[]) => {
    // 완료한 일감에서도 고칠 수 있어, 완료 시각이 없던 예전 일감은 먼저 굳힌다(월별 정리에서 달이 안 바뀌게).
    updateJob(jobId, (job) => ({
      ...pinLegacyCompletedAt(job),
      links: links.map((link) => ({ ...link })),
      updatedAt: new Date().toISOString(),
    }));
  }, [updateJob]);

  const createAddon = useCallback((jobId: string, input: Omit<CreateAddonInput, "addonId" | "createdAt">) => {
    let addonId = "";
    updateJob(jobId, (job) => {
      const addon = createAddonDraft(job, input);
      addonId = addon.id;
      return { ...job, addons: [...job.addons, addon], updatedAt: addon.createdAt };
    });
    return addonId;
  }, [updateJob]);

  const confirmAddon = useCallback((jobId: string, addonId: string) => {
    // 확정은 금액·원가·마감·Todo를 바꾼다. 끝난 일감이 뒤늦게 흔들리지 않도록
    // 취소와 같은 조건으로 막는다. 화면 가드만으로는 오래된 탭을 막지 못한다.
    updateJob(jobId, (job) => (job.status === "active" ? applyConfirmedAddon(job, addonId) : job));
  }, [updateJob]);

  const cancelAddon = useCallback((jobId: string, addonId: string) => {
    updateJob(jobId, (job) => (job.status === "active" ? applyCancelledAddon(job, addonId) : job));
  }, [updateJob]);

  const updateSettings = useCallback((updates: Partial<AppSettings>) => {
    commitState((current) => ({ ...current, settings: { ...current.settings, ...updates } }));
  }, [commitState]);

  /** Hosted는 서버 RPC, 로컬 데모는 저장 상태로 계정당 한 번만 적용한다. */
  const activateInviteCode = useCallback(async (rawCode: string) => {
    const code = normalizeInviteCode(rawCode);
    if (!code) return { ok: false, message: "베타 이용 코드를 입력해주세요." };

    // hosted에서는 서버가 코드를 검증하고 기간을 적는다.
    // 브라우저 판정만으로 Pro를 주면 화면과 서버가 어긋나 저장이 거부된다.
    if (hostedRequested) {
      const client = getSupabaseBrowserClient();
      const ownerId = hostedOwnerRef.current;
      if (!client || !ownerId) {
        return { ok: false, message: "로그인 뒤에 코드를 넣을 수 있어요." };
      }
      try {
        const result = await redeemHostedInviteCode(client, code);
        if (result.status === "already_redeemed") {
          return { ok: false, message: "베타 Pro는 계정당 한 번만 사용할 수 있어요.", reason: "already_redeemed" as const };
        }
        if (result.status === "rate_limited") {
          return { ok: false, message: "코드를 여러 번 잘못 넣었어요. 한 시간 뒤에 다시 시도해주세요." };
        }
        if (result.status !== "ok") {
          return { ok: false, message: "확인되지 않는 코드예요. 받은 코드를 다시 확인해주세요." };
        }
        const subscription = await loadHostedSubscription(client, ownerId);
        setHostedSubscription(subscription);
        return { ok: true, message: `코드를 확인했어요. ${BETA_GRANT_DAYS}일 동안 Pro를 무제한으로 써요.` };
      } catch {
        return { ok: false, message: "코드를 확인하지 못했어요. 잠시 뒤에 다시 시도해주세요." };
      }
    }

    if (!isValidInviteCode(code)) {
      return { ok: false, message: "확인되지 않는 코드예요. 받은 코드를 다시 확인해주세요." };
    }

    const current = stateRef.current;
    const alreadyActive = current.betaAccess
      && current.betaAccess.code === code
      && Date.parse(current.betaAccess.expiresAt) > Date.now();
    if (alreadyActive) {
      return { ok: false, message: "이미 적용된 코드예요." };
    }
    // 코드 종류를 바꿔도 계정당 한 번만 허용한다.
    if (current.redeemedInviteCodes.length > 0) {
      return { ok: false, message: "베타 Pro는 계정당 한 번만 사용할 수 있어요.", reason: "already_redeemed" as const };
    }

    const grantedAt = new Date().toISOString();
    commitState((previous) => ({
      ...previous,
      betaAccess: { code, grantedAt, expiresAt: betaExpiresAt(grantedAt) },
      redeemedInviteCodes: addRedeemedCode(previous.redeemedInviteCodes, code),
    }));
    return { ok: true, message: `코드를 확인했어요. ${BETA_GRANT_DAYS}일 동안 Pro를 무제한으로 써요.` };
  }, [commitState, hostedRequested]);

  const resetDemo = useCallback(() => {
    if (hostedRequested) {
      return;
    }
    const fresh = resetState();
    saveState(fresh);
    setCurrentState(fresh);
  }, [hostedRequested, setCurrentState]);

  // 알림도 같은 기준 시각을 쓴다. 그래야 탭을 열어둔 채 자정이나 브리핑 시각을 넘겨도 갱신된다.
  const alerts = useMemo(() => {
    const reference = new Date(now);
    const referenceDate = `${reference.getFullYear()}-${String(reference.getMonth() + 1).padStart(2, "0")}-${String(reference.getDate()).padStart(2, "0")}`;
    const referenceTime = `${String(reference.getHours()).padStart(2, "0")}:${String(reference.getMinutes()).padStart(2, "0")}`;
    return deriveInAppAlerts(state.jobs, state.settings, referenceDate, referenceTime);
  }, [state.jobs, state.settings, now]);

  const limits = PLAN_LIMITS[plan];
  const activeJobs = useMemo(() => countActiveJobs(state.jobs), [state.jobs]);
  const jobLimitHit = useMemo(
    () => jobLimitReached(plan, state.jobs, state.jobsCreatedTotal ?? 0),
    [plan, state.jobs, state.jobsCreatedTotal],
  );
  const canCreateJob = jobLimitHit === null;
  const canCreatePackage = useMemo(() => canCreatePackageFor(plan, state.packages), [plan, state.packages]);
  const canCreateOption = useMemo(() => canCreateOptionFor(plan, state.options), [plan, state.options]);

  const value = useMemo(
    () => ({
      ...state,
      hydrated,
      runtimeMode: boundary.requestedMode,
      authStatus,
      authError,
      userEmail,
      userId,
      saveStatus,
      saveError,
      realtimeStatus,
      realtimeError,
      alerts,
      plan,
      basePlan,
      planAccess,
      limits,
      activeJobCount: activeJobs,
      canCreateJob,
      jobLimitHit,
      canCreatePackage,
      canCreateOption,
      activateInviteCode,
      signInWithGoogle,
      signOut,
      deleteAccount,
      createJob,
      toggleTask,
      toggleIntake,
      toggleBriefQuestion,
      updateBriefNote,
      clearBriefAnswer,
      markBriefAnswersSeen,
      toggleJobWaiting,
      completeJob,
      setJobSource,
      markStartShared,
      updateJobInfo,
      deleteJob,
      setRevisionPortalEnabled,
      rotateRevisionPortalToken,
      recordRevision,
      revertRevision,
      completeRevision,
      markRevisionExtraScope,
      recordPublicRevision,
      answerPublicBriefQuestions,
      savePackage,
      archivePackage,
      saveOption,
      archiveOption,
      applyIndustryStarter,
      updateJobLinks,
      createAddon,
      confirmAddon,
      cancelAddon,
      updateSettings,
      resetDemo,
    }),
    [state, hydrated, boundary.requestedMode, authStatus, authError, userEmail, userId, saveStatus, saveError, realtimeStatus, realtimeError, alerts, plan, basePlan, planAccess, limits, activeJobs, canCreateJob, jobLimitHit, canCreatePackage, canCreateOption, activateInviteCode, signInWithGoogle, signOut, deleteAccount, createJob, toggleTask, toggleIntake, toggleBriefQuestion, updateBriefNote, clearBriefAnswer, markBriefAnswersSeen, toggleJobWaiting, completeJob, setJobSource, markStartShared, updateJobInfo, deleteJob, setRevisionPortalEnabled, rotateRevisionPortalToken, recordRevision, revertRevision, completeRevision, markRevisionExtraScope, recordPublicRevision, answerPublicBriefQuestions, savePackage, archivePackage, saveOption, archiveOption, applyIndustryStarter, updateJobLinks, createAddon, confirmAddon, cancelAddon, updateSettings, resetDemo],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
      {hostedRequested && authStatus === "signed_in" && saveStatus === "error" && (
        <aside
          role="alert"
          aria-live="assertive"
          data-testid="hosted-recovery-banner"
          className="hostedRecoveryBanner"
        >
          <strong style={{ display: "block", marginBottom: 5 }}>저장 복구가 필요해요</strong>
          <p style={{ margin: "0 0 12px", fontSize: 13 }}>{saveError}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className="primaryButton"
              disabled={recoveryPending}
              onClick={() => {
                if (window.confirm("서버의 다른 변경은 합치고, 같은 항목은 이 기기의 편집으로 저장할까요?")) {
                  void resolveHostedDraft("local");
                }
              }}
            >
              {recoveryPending ? "복구 중…" : "이 기기 편집으로 재시도"}
            </button>
            <button
              type="button"
              className="quietButton"
              disabled={recoveryPending}
              onClick={() => {
                if (window.confirm("이 기기의 보존본을 삭제하고 서버에 저장된 내용으로 돌아갈까요?")) {
                  void resolveHostedDraft("server");
                }
              }}
            >
              서버본 사용
            </button>
          </div>
        </aside>
      )}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return value;
}

export { addCalendarDays as addDaysISO, getRevisionSummary };
export type { Job, Task, JobLink, PackageTemplate, OptionTemplate };

export function formatWon(value: number) {
  return `${new Intl.NumberFormat("ko-KR").format(value)}원`;
}

export function formatShortDate(value: string) {
  const [, month, day] = value.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}

export function getDday(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  const due = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((due.getTime() - today.getTime()) / 86_400_000);
  if (diff === 0) return "오늘 마감";
  if (diff > 0) return `D-${diff}`;
  return `${Math.abs(diff)}일 지연`;
}
