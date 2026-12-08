"use client";

import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { Check, CheckCircle2, LockKeyhole, RefreshCw, Send, ShieldCheck } from "lucide-react";

import { Brand } from "@/components/brand";
import {
  CUSTOMER_DRAFT_STAGE,
  CUSTOMER_STAGE_LABELS,
  customerCompletedLabel,
  type CustomerAddons,
  type CustomerRequest,
  type CustomerStage,
} from "@/lib/domain/customer-stage";
import type { RevisionChannel, RevisionUsage } from "@/lib/domain/types";
import { getPublicServiceConfig } from "@/lib/policies";

const REQUEST_FORM_ID = "revision-request-form";
/** 고객 화면에서 소개로 넘어온 방문을 세려고 유입 표시를 붙인다(값 규칙은 acquisition-link.ts). 고객을 구분하는 값은 넣지 않는다. */
export const PUBLIC_REVISION_ABOUT_HREF = "/?utm_source=client-link&utm_medium=referral&utm_campaign=revision-page";
// 진행 중 화면의 표시(2026-11-19 허니북 벤치마킹: 고객이 받는 화면에 서비스 이름이 붙어 유입 통로가 된다). 끝난 화면과 구분해 센다.
export const PUBLIC_REVISION_MADE_WITH_HREF = "/?utm_source=client-link&utm_medium=referral&utm_campaign=revision-active";

/**
 * 고객 수정요청 화면의 겉모습만 담는다.
 * 실제 링크(/r/[token])와 체험 링크(/demo/r)가 같은 화면을 쓰도록 저장·네트워크는 부르지 않고,
 * 요청을 어디에 남길지는 onSubmit을 넘기는 쪽이 정한다.
 */
export function PublicRevisionPrivacyNotice() {
  const service = getPublicServiceConfig();

  return (
    <aside className="publicRevisionPrivacyNotice" aria-label="개인정보 처리 안내">
      {/* 문구는 그대로 두고 접기만 한다. 펼치면 전체 내용을 읽을 수 있고, 방침 링크는 늘 보인다. */}
      <details>
        <summary><strong>개인정보 처리 안내</strong><span>무엇을 저장하는지 보기</span></summary>
        <p>
          이름·담당자명(선택), 수정 요청 원문과 접수 시각을 요청 전달·처리 기록 목적으로 저장하며,
          연결된 일감 또는 계정이 삭제될 때 함께 삭제합니다. 주민번호·건강정보·계좌 비밀번호 같은 민감한 내용은 적지 마세요.
        </p>
      </details>
      <div>
        <Link href="/privacy">개인정보처리방침</Link>
        <span aria-hidden="true"> · </span>
        <span>운영자 {service.operatorName ?? "정보 연결 전"}</span>
        {service.supportEmail && (
          <>
            <span aria-hidden="true"> · </span>
            <a href={`mailto:${service.supportEmail}`}>문의</a>
          </>
        )}
      </div>
    </aside>
  );
}

export function PublicRevisionLoading() {
  return <main className="publicRevisionPage"><p>수정요청 화면을 준비하고 있어요.</p></main>;
}

export function PublicRevisionUnavailable({ message }: { message: string }) {
  return (
    <main className="publicRevisionPage">
      <section className="publicRevisionCard publicRevisionEmpty">
        <header className="publicRevisionHeader"><Brand /></header>
        <span className="publicRevisionEmptyIcon" aria-hidden="true"><LockKeyhole size={28} /></span>
        <h1>사용할 수 없는 링크예요</h1>
        <p>{message}</p>
        <div className="publicRevisionNextStep" data-testid="unavailable-next-step">
          <strong>이렇게 해 보세요</strong>
          <p>이 링크를 보낸 작업자에게 새 수정 요청 링크를 보내 달라고 말해 주세요. 작업자가 링크를 다시 만들면 예전 주소는 열리지 않아요.</p>
        </div>
        <p className="publicRevisionAbout"><Link href={PUBLIC_REVISION_ABOUT_HREF}>일감체크가 무엇인지 보기</Link></p>
        <PublicRevisionPrivacyNotice />
      </section>
    </main>
  );
}

/**
 * 불러오다 실패했을 때(통신 오류 등). 링크가 꺼진 것과 구분한다.
 * 멀쩡한 링크를 '사용할 수 없는 링크'라고 하면 고객이 작업자에게 새 링크를 달라고 헛걸음한다.
 */
export function PublicRevisionLoadFailed({ onRetry, retrying = false }: { onRetry: () => void; retrying?: boolean }) {
  return (
    <main className="publicRevisionPage">
      <section className="publicRevisionCard publicRevisionEmpty">
        <header className="publicRevisionHeader"><Brand /></header>
        <span className="publicRevisionEmptyIcon" aria-hidden="true"><RefreshCw size={28} /></span>
        {/* 화면낭독기가 실패를 바로 읽도록 알림 역할을 단다. 다시 불러오는 동안에도 이 화면을 그대로 둔다(버튼 초점 유지). */}
        <div role="alert">
          <h1>화면을 불러오지 못했어요</h1>
          <p>링크가 꺼진 것은 아닐 수 있어요. 인터넷 연결을 확인하거나 잠시 뒤 다시 불러와 주세요.</p>
        </div>
        <p>
          <button
            type="button"
            className="primaryButton"
            aria-disabled={retrying}
            onClick={() => { if (!retrying) onRetry(); }}
            data-testid="public-revision-retry"
          >
            {retrying ? "불러오는 중이에요" : "다시 불러오기"}
          </button>
        </p>
        <div className="publicRevisionNextStep" data-testid="load-failed-next-step">
          <strong>계속 안 되면</strong>
          <p>잠시 뒤 같은 링크를 다시 열어 보세요. 그래도 안 열리면 링크를 보낸 작업자에게 알려 주세요.</p>
        </div>
        <PublicRevisionPrivacyNotice />
      </section>
    </main>
  );
}

/** 서버가 준 제목이 이미 "고객 · 패키지" 모양이면 패키지 이름을 다시 붙이지 않는다. */
function titleLineOf(title: string, packageName: string): string {
  return title === packageName || title.endsWith(` · ${packageName}`) ? title : `${title} · ${packageName}`;
}

const REQUEST_STATUS_TEXT: Record<CustomerRequest["status"], { label: string; detail: string }> = {
  pending: { label: "접수됨", detail: "확인 대기" },
  done: { label: "반영됨", detail: "수정 완료" },
  extra: { label: "추가 작업 검토", detail: "포함 수정 범위 밖이라 작업자가 따로 안내해요" },
  rejected: { label: "반려", detail: "포함 수정으로 세지 않았어요" },
};

/** 작업자가 직접 적은 요청의 받은 경로. 뒤에 '주신 요청'을 붙여 읽는다. */
const REQUEST_CHANNEL_TEXT: Record<RevisionChannel, string> = {
  kakao: "카카오톡으로",
  kmong: "크몽으로",
  soomgo: "숨고로",
  instagram: "인스타그램으로",
  discord: "디스코드로",
  phone: "전화로",
  other: "다른 경로로",
};

/**
 * 요청과 처리 상태. 고객이 링크로 남긴 요청은 원문을, 작업자가 직접 적은 요청은 받은 경로만 보인다.
 * 작업자 메모·직접 적은 요청의 원문·내부 분류명은 없다.
 */
function PublicRevisionRequestList({ requests }: { requests?: CustomerRequest[] }) {
  if (!requests || requests.length === 0) return null;
  // 직접 적은 요청이 섞이면 고객이 이 링크로 '남긴' 건수가 아니므로 '요청 기록'이라고 부른다.
  const heading = requests.some((request) => request.source === "manual") ? "요청 기록" : "남기신 요청";
  return (
    <section className="publicRevisionRequests" aria-labelledby="public-revision-requests-title">
      <h2 id="public-revision-requests-title">{heading} <span>{requests.length}건</span></h2>
      <ul aria-label={heading}>
        {requests.map((request, index) => {
          const text = REQUEST_STATUS_TEXT[request.status];
          const date = customerCompletedLabel(request.submittedAt);
          return (
            <li key={`${index}-${request.submittedAt ?? ""}`} data-status={request.status} data-source={request.source === "manual" ? "manual" : undefined}>
              <p className="publicRevisionRequestMeta">
                <strong>{text.label}</strong>
                <span>{request.status === "done" && request.sequence ? `${text.detail} ${request.sequence}회차` : text.detail}</span>
                {/* 직접 적은 요청의 시각은 고객이 보낸 때가 아니라 작업자가 적은 때라 '기록'이라고 쓴다. */}
                {date && <span>{date} {request.source === "manual" ? "기록" : "접수"}</span>}
              </p>
              {request.source === "manual"
                ? <p className="publicRevisionRequestChannel">{REQUEST_CHANNEL_TEXT[request.channel] ?? REQUEST_CHANNEL_TEXT.other} 주신 요청</p>
                : <p className="publicRevisionRequestBody">{request.body}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 확인 대기가 남은 포함 수정보다 많으면, 넘는 건수는 추가 작업이 될 수 있다고 미리 알린다. */
function PendingOverNotice({ revision }: { revision: { remaining: number; pending?: number } }) {
  const pending = revision.pending ?? 0;
  if (pending <= revision.remaining) return null;
  return (
    <p className="publicRevisionPendingOver" data-testid="revision-pending-over">
      확인 대기 {pending}건 · 남은 포함 수정 {revision.remaining}회라 {pending - revision.remaining}건은 추가 작업이 될 수 있어요
    </p>
  );
}

export type PublicRevisionCompletedProps = {
  title: string;
  packageName: string;
  /** 완료 날짜(예: "11월 3일"). 모르면 비워 둔다. */
  completedLabel?: string;
  workerName?: string;
  requests?: CustomerRequest[];
};

/** 작업자가 링크를 켠 채 일감을 완료했을 때 고객이 보는 화면. 새 요청은 받지 않는다. */
export function PublicRevisionCompleted({ title, packageName, completedLabel, workerName, requests }: PublicRevisionCompletedProps) {
  return (
    <main className="publicRevisionPage">
      <section className="publicRevisionCard publicRevisionDone">
        <header className="publicRevisionHeader"><Brand /></header>
        <div className="publicRevisionDoneIntro">
          <span className="publicRevisionDoneIcon" aria-hidden="true"><CheckCircle2 size={28} /></span>
          {workerName && <p className="publicRevisionWorker" data-testid="revision-worker">{workerName}</p>}
          <p className="publicRevisionTitleLine">{titleLineOf(title, packageName)}</p>
          <h1>작업이 완료됐어요</h1>
          {completedLabel && <p className="publicRevisionDoneDate" data-testid="completed-date">{completedLabel} 완료</p>}
        </div>
        <div className="publicRevisionNextStep" data-testid="completed-next-step">
          <strong>더 필요한 게 있으면</strong>
          <p>추가 요청은 평소 대화창으로 말씀해 주세요. 이 링크로는 새 요청을 받지 않아요.</p>
        </div>
        <PublicRevisionRequestList requests={requests} />
        <p className="publicRevisionAbout"><Link href={PUBLIC_REVISION_ABOUT_HREF}>일감체크가 무엇인지 보기</Link></p>
        <PublicRevisionPrivacyNotice />
      </section>
    </main>
  );
}

/** pending: 확인 대기(지금 규칙). used/extra_scope는 migration 전 서버가 돌려주는 옛 영수증이다. */
export type PublicRevisionUsage = RevisionUsage;

export type PublicRevisionViewProps = {
  title: string;
  packageName: string;
  /** pending은 접수됐지만 작업자가 아직 처리하지 않은 요청 수. 모르면 비워 둔다. */
  revision: { included: number; used: number; remaining: number; pending?: number };
  /** 작업자가 정한 '시작 전 받을 자료' 중 아직 받지 못한 것의 이름. 없으면 그리지 않는다. */
  intakePending?: string[];
  /** 착수 전 질문 중 아직 답을 받지 못한 것의 질문 글. 없거나 모르면(옛 서버) 그리지 않는다. 작업자 메모는 받지 않는다. */
  briefPending?: string[];
  /** 작업자(가게) 이름. 서버가 내려 주지 않는 실제 링크에서는 비워 둔다. */
  workerName?: string;
  /** 마감 표시(예: "11월 6일 · 7일 남음"). 모르면 비워 둔다. */
  dueLabel?: string;
  /** 진행 단계. 모르면 비워 두고, 그러면 단계 칩을 그리지 않는다. */
  stage?: CustomerStage;
  /** 할 일 완료 개수. 이름은 내보내지 않고 개수만 보여 준다. 할 일이 없으면 그리지 않는다. */
  progress?: { done: number; total: number };
  /** 고객이 링크로 남긴 요청과 처리 상태. 모르면(옛 서버) 비워 두고, 그러면 목록을 그리지 않는다. */
  requests?: CustomerRequest[];
  /** 작업자가 확정한 추가 작업의 건수와 늘어난 기간. 금액은 받지도 보여 주지도 않는다. 모르면(옛 서버) 비워 둔다. */
  addons?: CustomerAddons;
  badgeLabel: string;
  footnote: string;
  /** 성공하면 차감 결과를 돌려주고, 실패하면 고객에게 보여줄 문구로 throw한다. */
  onSubmit: (input: { name: string; content: string }) => Promise<PublicRevisionUsage>;
  /** 카드 위에 붙는 안내(체험 화면 표시 등). 실제 링크에서는 비워 둔다. */
  before?: ReactNode;
  pageClassName?: string;
  /**
   * 입력칸 아래 '이 링크를 계속 쓰면 되고, 대화창 요청도 여기에 기록한다' 안내를 그릴지.
   * 고객에게 링크를 보낼 수 있는 로그인 모드와 체험 링크에서만 켠다. 이 브라우저 저장 모드는 링크를 고객에게 못 보내서 끈다.
   */
  showLinkNote?: boolean;
};

export const SHORT_REQUEST_MESSAGE = "수정 요청 내용을 두 글자 이상 적어 주세요.";

export function PublicRevisionView({
  title,
  packageName,
  revision,
  intakePending,
  briefPending,
  workerName,
  dueLabel,
  stage,
  progress,
  requests,
  addons,
  badgeLabel,
  footnote,
  onSubmit,
  before,
  pageClassName,
  showLinkNote = false,
}: PublicRevisionViewProps) {
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [receipt, setReceipt] = useState<PublicRevisionUsage | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleLine = titleLineOf(title, packageName);
  const beforeDraft = stage !== undefined && stage < CUSTOMER_DRAFT_STAGE;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    // 입력칸의 최소 길이 검사는 공백도 글자로 센다. 서버는 앞뒤 공백을 뺀 2자부터 받으므로 여기서 먼저 알려 준다.
    if (content.trim().length < 2) {
      setError(SHORT_REQUEST_MESSAGE);
      return;
    }
    setPending(true);
    try {
      setReceipt(await onSubmit({ name, content }));
      setContent("");
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "요청을 저장하지 못했어요.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className={pageClassName ? `publicRevisionPage ${pageClassName}` : "publicRevisionPage"}>
      {before}
      <section className="publicRevisionCard">
        <header className="publicRevisionHeader">
          <Brand />
          <span className="localDemoBadge"><ShieldCheck size={14} /> {badgeLabel}</span>
        </header>

        {receipt ? (
          <div className="revisionReceipt" role="status">
            <CheckCircle2 size={36} />
            <h1>수정 요청을 남겼어요</h1>
            <p>
              {receipt === "pending"
                ? revision.remaining > 0
                  ? "요청을 접수했어요. 작업자가 수정을 마치면 그때 포함 수정 1회로 세요."
                  : "요청을 접수했어요. 남은 포함 수정이 없어서, 추가 작업으로 진행할지 작업자가 먼저 알려 드려요."
                : receipt === "used"
                  ? "포함 수정 1회로 접수됐어요. 요청 내용과 접수 시각이 작업자에게 기록됐어요."
                  : "포함된 수정 횟수를 넘어 추가 작업 검토 요청으로 기록됐어요."}
            </p>
            <div className="publicRevisionNextStep" data-testid="revision-next-step">
              <strong>다음에 일어나는 일</strong>
              <p>
                {receipt === "extra_scope" || (receipt === "pending" && revision.remaining === 0)
                  ? "남은 포함 수정이 없어서, 추가 작업으로 진행할지 작업자가 먼저 확인하고 알려 드려요."
                  : "작업자가 요청을 확인하고 평소 연락하던 방법으로 답해 드려요."}
                {" "}남은 포함 수정은 {revision.remaining}회예요.
              </p>
              <PendingOverNotice revision={revision} />
            </div>
            <button type="button" className="primaryButton" onClick={() => setReceipt(null)}>다른 요청 남기기</button>
          </div>
        ) : (
          <>
            <div className="publicRevisionIntro">
              {workerName && <p className="publicRevisionWorker" data-testid="revision-worker">{workerName}</p>}
              <p className="publicRevisionTitleLine">{titleLine}</p>
              <h1>수정할 내용을 한 번에 남겨주세요</h1>
              <p>남겨주신 내용은 접수 시각과 함께 기록돼요. 서로 다른 수정사항은 번호를 붙이면 더 정확해요.</p>
              {/* 입력칸이 단계·자료·요청 목록 아래에 있어서, 요청만 남기러 온 고객이 바로 갈 수 있게 한다. */}
              <a className="publicRevisionJump" href={`#${REQUEST_FORM_ID}`}>수정 요청 바로 남기기</a>
            </div>

            <dl className="publicRevisionFacts" data-has-due={Boolean(dueLabel)}>
              <div className="publicRevisionCounter">
                <dt>남은 수정</dt>
                <dd><strong data-testid="revision-remaining">{revision.remaining}</strong><span>회</span></dd>
                <dd className="publicRevisionFactSub">전체 {revision.included}회 중 {revision.used}회 사용</dd>
                {(revision.pending ?? 0) > 0 && (
                  <dd className="publicRevisionFactSub" data-testid="revision-pending">확인 대기 {revision.pending}건</dd>
                )}
              </div>
              {dueLabel && (
                <div className="publicRevisionDue">
                  <dt>마감</dt>
                  <dd data-testid="revision-due">{dueLabel}</dd>
                </div>
              )}
            </dl>
            <PendingOverNotice revision={revision} />
            {addons && addons.count > 0 && (
              <p className="publicRevisionAddons" data-testid="revision-addons">
                추가 작업 {addons.count}건이 확정됐어요.{addons.days > 0 ? ` 추가 작업으로 ${addons.days}일이 더해졌어요.` : ""}
              </p>
            )}

            {stage !== undefined && (
              <ol className="customerStageChips" aria-label="진행 단계">
                {CUSTOMER_STAGE_LABELS.map((label, index) => {
                  const state = index < stage ? "done" : index === stage ? "current" : "todo";
                  return (
                    <li key={label} data-state={state} aria-current={state === "current" ? "step" : undefined}>
                      {state === "done" && <Check size={13} aria-hidden="true" />}
                      <span>{label}</span>
                      {state === "current" && <em>지금</em>}
                    </li>
                  );
                })}
              </ol>
            )}
            {stage !== undefined && progress && progress.total > 0 && (
              <p className="customerStageProgress" data-testid="revision-progress">할 일 {progress.total}개 중 {progress.done}개 완료</p>
            )}

            {intakePending && intakePending.length > 0 && (
              <div className="publicRevisionNextStep publicRevisionIntake" data-testid="revision-intake-pending">
                <strong>작업을 시작하려면 아직 필요한 자료</strong>
                <ul>
                  {intakePending.map((label, index) => <li key={`${index}-${label}`}>{label}</li>)}
                </ul>
                <p>평소 대화창으로 보내 주세요. 받으면 작업자가 이 목록에서 지워요.</p>
              </div>
            )}
            {/* 착수 전 질문 중 아직 답을 받지 못한 것. 제목은 카톡 안내문의 [알려 주실 것]과 같은 말, 모양은 받을 자료와 같다. */}
            {briefPending && briefPending.length > 0 && (
              <div className="publicRevisionNextStep publicRevisionIntake" data-testid="revision-brief-pending">
                <strong>알려 주실 것</strong>
                <ol>
                  {briefPending.map((question, index) => <li key={`${index}-${question}`}>{question}</li>)}
                </ol>
                <p>평소 대화창으로 답해 주세요. 답을 받으면 작업자가 이 목록에서 지워요.</p>
              </div>
            )}

            <PublicRevisionRequestList requests={requests} />

            {/* 수정 횟수는 접수가 아니라 작업자가 수정을 마칠 때 쓴다(engine.ts completeRevision). 질문만 하려다 횟수를 걱정하지 않도록 제출 전에 알린다. */}
            <div className="publicRevisionNextStep" data-testid="revision-how-it-counts">
              <strong>요청을 남기면</strong>
              {beforeDraft && (
                <p className="publicRevisionBeforeDraft" data-testid="revision-before-draft">
                  아직 시안 전이에요. 수정은 시안을 보신 뒤 남겨 주세요.
                </p>
              )}
              <p>
                {revision.remaining > 0
                  ? "먼저 접수되고, 작업자가 수정을 마치면 그때 포함 수정 1회로 세요."
                  : "남은 포함 수정이 없어서, 새 요청은 작업자가 추가 작업으로 따로 협의해요."}
                {" "}질문은 평소 대화창으로 해 주시고, 답도 평소 연락하던 방법으로 드려요.
              </p>
            </div>

            <form id={REQUEST_FORM_ID} className="publicRevisionFields" onSubmit={submit}>
              <label>
                <span>이름 또는 담당자명 <small>선택</small></span>
                <input maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="예: 김담당" />
              </label>
              <label>
                <span>수정 요청 내용</span>
                <textarea required minLength={2} maxLength={4000} value={content} onChange={(event) => setContent(event.target.value)} placeholder={"1. 메인 문구를 바꿔주세요.\n2. 두 번째 이미지가 모바일에서 잘리지 않게 수정해주세요."} rows={7} />
              </label>
              <button className="primaryButton publicRevisionSubmit" type="submit" disabled={pending}>
                <Send size={17} /> {pending ? "저장 중…" : "요청 남기기"}
              </button>
              {error && <p className="publicRevisionError" role="alert">{error}</p>}
            </form>
            {/* 링크를 매번 새로 받아야 하는지, 대화창으로 말한 요청은 어디에 남는지 묻지 않아도 되게 입력칸 바로 아래에 한 줄로 둔다.
                작업자가 재발급하면 이 주소는 닫히므로 '끝까지 그대로'라고 약속하지 않는다. */}
            {showLinkNote && (
              <p className="publicRevisionLinkNote" data-testid="revision-link-note">
                작업자가 새 링크를 보내기 전까지 이 링크를 계속 쓰시면 돼요. 평소 대화창으로 말씀하신 요청도 작업자가 여기에 함께 기록해요.
              </p>
            )}
            <p className="publicRevisionFootnote">{footnote}</p>
          </>
        )}
        <PublicRevisionPrivacyNotice />
        <p className="publicRevisionAbout publicRevisionMadeWith" data-testid="public-revision-made-with">
          <span>이 화면은 일감체크로 만들었어요.</span>{" "}
          <Link href={PUBLIC_REVISION_MADE_WITH_HREF}>일감체크가 무엇인지 보기</Link>
        </p>
      </section>
    </main>
  );
}
