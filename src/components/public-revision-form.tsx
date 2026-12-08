"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  PublicRevisionCompleted,
  PublicRevisionLoadFailed,
  PublicRevisionLoading,
  PublicRevisionUnavailable,
  PublicRevisionView,
} from "@/components/public-revision-view";
import { getRevisionSummary, useWorkspace } from "@/components/workspace-provider";
import {
  customerAddonsOf,
  customerCompletedLabel,
  customerDueLabel,
  customerProgressOf,
  customerRequestsOf,
  customerStageFromProgress,
  pendingBriefQuestionLabels,
  pendingIntakeLabels,
  type BriefAnswerInput,
  type BriefAnswerResult,
  type CustomerProgress,
} from "@/lib/domain";
import { localToday } from "@/lib/store";
import {
  getHostedPublicRevisionSummary,
  getHostedRuntimeBoundary,
  getSupabaseBrowserClient,
  submitHostedBriefAnswers,
  submitHostedPublicRevision,
  type PublicRevisionSummary,
} from "@/lib/supabase";

export function PublicRevisionForm({ token }: { token: string }) {
  const { jobs, settings, hydrated, recordPublicRevision, answerPublicBriefQuestions } = useWorkspace();
  const hosted = useMemo(() => getHostedRuntimeBoundary().requestedMode === "hosted", []);
  const localMatch = useMemo(
    () => jobs.find((item) => item.revisionPortalToken === token),
    [jobs, token],
  );
  // 링크를 켠 채 완료한 일감은 완료 화면을, 끈 링크·보관한 일감은 '사용할 수 없음'을 보인다.
  const localJob = localMatch?.revisionPortalEnabled && localMatch.status !== "archived" ? localMatch : undefined;
  const [hostedSummary, setHostedSummary] = useState<PublicRevisionSummary | null>(null);
  const [loading, setLoading] = useState(hosted);
  const [error, setError] = useState<string | null>(null);
  // 불러오다 실패한 것(통신 오류)은 링크가 꺼진 것과 다르다. 다시 불러오기를 누르면 attempt가 올라가 다시 읽는다.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const retryIdentityRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const answerRetryIdentityRef = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => {
    if (!hosted) return;
    const client = getSupabaseBrowserClient();
    if (!client) {
      const timer = window.setTimeout(() => {
        setError("링크를 열 수 없어요. 작업자에게 링크를 다시 받아 주세요.");
        setLoading(false);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    let cancelled = false;
    void getHostedPublicRevisionSummary(client, token)
      .then((summary) => { if (!cancelled) setHostedSummary(summary); })
      .then(() => { if (!cancelled) setLoadFailed(false); })
      .catch(() => { if (!cancelled) { setHostedSummary(null); setLoadFailed(true); } })
      .finally(() => { if (!cancelled) { setLoading(false); setRetrying(false); } });
    return () => { cancelled = true; };
  }, [hosted, token, attempt]);

  async function submit({ name, content }: { name: string; content: string }) {
    if (hosted) {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("링크를 열 수 없어요. 작업자에게 링크를 다시 받아 주세요.");
      const fingerprint = `${name.trim()}\u0000${content.trim()}`;
      if (retryIdentityRef.current?.fingerprint !== fingerprint) {
        retryIdentityRef.current = { fingerprint, key: crypto.randomUUID() };
      }
      const result = await submitHostedPublicRevision(client, {
        token,
        body: content,
        clientLabel: name,
        idempotencyKey: retryIdentityRef.current.key,
      });
      retryIdentityRef.current = null;
      setHostedSummary((current) => current ? {
        ...current,
        used: result.usage === "used" ? current.used + 1 : current.used,
        // 지금 규칙에서는 접수가 확인 대기로 쌓인다. 대기 건수를 모르는 옛 서버면 그대로 둔다.
        pending: result.usage === "pending" && current.pending !== undefined ? current.pending + 1 : current.pending,
        remaining: result.remaining,
        // 방금 남긴 요청도 되돌리지 않은 요청이라 진행 단계가 '수정'으로 바뀐다.
        hasOpenRevision: current.tasksTotal === undefined ? current.hasOpenRevision : true,
        // 목록을 아는 서버면 방금 남긴 요청을 맨 위에 '접수됨'으로 먼저 보여 준다(곧 서버 요약으로 맞춘다).
        requests: current.requests === undefined || result.usage !== "pending"
          ? current.requests
          : [{ status: "pending" as const, submittedAt: result.submittedAt, body: content.trim() }, ...current.requests].slice(0, 20),
      } : current);
      // 링크를 연 사이 작업자가 다른 요청을 '수정 완료'했을 수 있다. 처음 읽은 값으로 계산한 숫자 대신 서버 요약으로 맞춘다.
      void getHostedPublicRevisionSummary(client, token)
        .then((fresh) => { if (fresh) setHostedSummary(fresh); })
        .catch(() => undefined);
      return result.usage;
    }
    const result = recordPublicRevision(token, content, name);
    if (!result) throw new Error("사용할 수 없는 링크예요.");
    return result.usage;
  }

  // 착수 전 질문에 링크에서 바로 답하기. 로그인 모드는 서버 함수, 이 브라우저 저장 모드는 같은 규칙으로 이 브라우저의 일감에 적는다.
  async function submitAnswers(answers: BriefAnswerInput[]): Promise<BriefAnswerResult> {
    if (hosted) {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("링크를 열 수 없어요. 작업자에게 링크를 다시 받아 주세요.");
      // 실패 뒤 같은 답을 다시 보내면 같은 키를 써서, 앞선 요청이 실제로 저장됐어도 두 번 적지 않는다.
      const fingerprint = JSON.stringify(answers);
      if (answerRetryIdentityRef.current?.fingerprint !== fingerprint) {
        answerRetryIdentityRef.current = { fingerprint, key: crypto.randomUUID() };
      }
      const result = await submitHostedBriefAnswers(client, { token, answers, idempotencyKey: answerRetryIdentityRef.current.key });
      if (result.status === "unsupported") return result;
      answerRetryIdentityRef.current = null;
      if (result.answered === answers.length) {
        // 다 적혔으면 보낸 질문을 바로 목록에서 뺀다(곧 서버 요약으로 맞춘다). 일부만 적혔으면 어느 것인지 모르므로 서버 요약을 기다린다.
        const sent = new Set(answers.map((item) => item.question));
        setHostedSummary((current) => current?.briefPending
          ? { ...current, briefPending: current.briefPending.filter((question) => !sent.has(question)) }
          : current);
      }
      void getHostedPublicRevisionSummary(client, token)
        .then((fresh) => { if (fresh) setHostedSummary(fresh); })
        .catch(() => undefined);
      return result;
    }
    const answered = answerPublicBriefQuestions(token, answers);
    if (answered === null) throw new Error("사용할 수 없는 링크예요.");
    return { status: "ok", answered };
  }

  if (loading || (!hosted && !hydrated)) {
    return <PublicRevisionLoading />;
  }

  if (hosted && loadFailed && !hostedSummary) {
    return <PublicRevisionLoadFailed retrying={retrying} onRetry={() => { setRetrying(true); setAttempt((value) => value + 1); }} />;
  }

  if ((hosted && !hostedSummary) || (!hosted && !localJob)) {
    // 로컬 모드에는 서버가 없다. 이 브라우저에 그 일감이 아예 없으면 링크가 꺼진 게 아니라
    // 애초에 다른 기기에서 열린 것이다. 고객에게 잘못된 이유를 말하면 작업자에게 헛물을 켠다.
    const emptyReason = !hosted && !localMatch
      ? "이 링크는 작업자 기기에 저장된 일감을 여는 주소예요. 작업자에게 다시 요청해주세요."
      : "링크가 꺼졌거나 새 주소로 바뀌었어요.";
    return <PublicRevisionUnavailable message={error ?? emptyReason} />;
  }

  const revision = hostedSummary ?? getRevisionSummary(localJob!);
  const title = hostedSummary?.title ?? localJob!.clientLabel;
  const packageName = hostedSummary?.packageName ?? localJob!.packageSnapshot.name;
  // 새 RPC가 없는 DB에서는 hostedSummary에 진행 정보가 없다. 그때는 이름·마감·단계를 그리지 않는다.
  const progress: CustomerProgress | undefined = hostedSummary
    ? hostedSummary.tasksTotal === undefined
      ? undefined
      : {
          total: hostedSummary.tasksTotal,
          done: hostedSummary.tasksDone ?? 0,
          hasOpenRevision: hostedSummary.hasOpenRevision ?? false,
          intakePending: hostedSummary.intakePending?.length,
        }
    : customerProgressOf(localJob!);
  const dueDate = hostedSummary ? hostedSummary.dueDate : localJob!.dueDate;
  const workerName = (hostedSummary ? hostedSummary.workerName : settings.publicWorkerName)?.trim().slice(0, 40) || undefined;
  const requests = hostedSummary ? hostedSummary.requests : customerRequestsOf(localJob!);
  const intakePending = hostedSummary ? hostedSummary.intakePending : pendingIntakeLabels(localJob!);
  const briefPending = hostedSummary ? hostedSummary.briefPending : pendingBriefQuestionLabels(localJob!);
  // 옛 서버는 추가 작업을 알려 주지 않는다. 그때는 비워 두고 화면은 그 줄을 그리지 않는다.
  const addons = hostedSummary
    ? hostedSummary.addonsConfirmed === undefined
      ? undefined
      : { count: hostedSummary.addonsConfirmed, days: hostedSummary.addonDays ?? 0 }
    : customerAddonsOf(localJob!);

  const completed = hostedSummary ? hostedSummary.jobStatus === "completed" : localJob!.status === "completed";
  if (completed) {
    return (
      <PublicRevisionCompleted
        title={title}
        packageName={packageName}
        completedLabel={customerCompletedLabel(hostedSummary ? hostedSummary.completedAt : localJob!.completedAt)}
        workerName={workerName}
        requests={requests}
      />
    );
  }

  return (
    <PublicRevisionView
      title={title}
      packageName={packageName}
      revision={revision}
      intakePending={intakePending}
      briefPending={briefPending}
      onAnswer={submitAnswers}
      workerName={workerName}
      dueLabel={dueDate ? customerDueLabel(dueDate, localToday()) : undefined}
      stage={progress ? customerStageFromProgress(progress) : undefined}
      progress={progress}
      requests={requests}
      addons={addons}
      badgeLabel={hosted ? "보안 링크로 직접 전달" : "이 브라우저에 저장"}
      footnote={hosted ? "링크를 받은 사람만 요청할 수 있어요. 연락처·금액·다른 고객 정보는 공개하지 않아요." : "보내주신 내용은 지금 이 브라우저에만 저장돼요."}
      // 이 브라우저 저장 모드의 링크는 작업자 브라우저에서만 열려 고객에게 보낼 수 없다. '이 링크를 계속 쓰시면 돼요' 안내는 로그인 모드에서만.
      showLinkNote={hosted}
      onSubmit={submit}
    />
  );
}
