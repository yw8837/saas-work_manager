"use client";

import { CheckCircle2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { StateChip } from "@/components/due-tile";
import { BRIEF_ANSWER_MAX, customerCompletedLabel, isNewBriefAnswer, type BriefQuestion } from "@/lib/domain";

const CLEAR_ANSWER_CONFIRM = "고객이 링크에서 보낸 답을 지울까요? 지운 답은 되돌릴 수 없어요. '답 받음' 표시와 메모는 그대로예요.";

/**
 * 일감 상세의 '착수 전 질문'.
 * 고객은 평소 대화창으로 답하거나 고객 링크에서 바로 답한다. 대화창 답은 작업자가 옮겨 적지 않고 받았다고 체크만 하고, 메모는 필요할 때만 남긴다.
 * 링크 답(customerAnswer)은 질문 아래에 읽기 전용으로 보인다. '답 받음'을 풀어도 남고, 고객이 다시 답하면 새 답으로 바뀐다.
 * 작업자는 '답 지우기'(한 번 확인)로 고객 답을 지울 수 있다('답 받음'은 그대로).
 * 아직 보지 않은 답이 있으면 제목 옆에 '새 답 N'을 보이고, 이 구획을 그리면 본 것으로 적는다(`onSeen`). 이번에 보는 동안에는 표시를 둔다.
 * 남은 자료·질문을 다시 보내는 문구는 구획 머리의 `action`('남은 것만 문구 복사', 일감 화면이 넘김)이나 '고객에게 보낼 말'의 '남은 것 요청'에서 복사한다.
 */
export function StartChecklist({
  jobId,
  questions,
  active,
  onToggle,
  onNote,
  onClearAnswer,
  onSeen,
  localOnly = false,
  action,
}: {
  jobId: string;
  questions: BriefQuestion[];
  active: boolean;
  onToggle: (jobId: string, questionId: string) => void;
  onNote: (jobId: string, questionId: string, note: string) => void;
  /** 고객 링크 답 지우기. 개인정보를 지우는 수단이라 완료한 일감에서도 누를 수 있다. */
  onClearAnswer?: (jobId: string, questionId: string) => void;
  /** 새 답을 본 것으로 적기. 새 답이 있을 때만 부른다. */
  onSeen?: (jobId: string) => void;
  /** 이 브라우저 저장 모드: 고객 링크가 이 브라우저에서만 열려 고객이 링크에서 답할 수 없다. */
  localOnly?: boolean;
  /** 구획 머리 오른쪽에 둘 행동(남은 것만 문구 복사). */
  action?: ReactNode;
}) {
  const answered = questions.filter((item) => item.answeredAt).length;
  const newIds = questions.filter(isNewBriefAnswer).map((item) => item.id);
  // 이번에 보는 동안 새 답이었던 질문. 본 것으로 적혀도 화면을 떠나기 전까지는 '새 답'으로 센다.
  const [visitNewIds, setVisitNewIds] = useState<string[]>(newIds);
  const arrived = newIds.filter((id) => !visitNewIds.includes(id));
  if (arrived.length > 0) setVisitNewIds([...visitNewIds, ...arrived]);
  const newCount = visitNewIds.filter((id) => questions.some((item) => item.id === id && typeof item.customerAnswer === "string" && item.customerAnswer !== "")).length;
  const newKey = newIds.join(",");
  useEffect(() => {
    if (newKey) onSeen?.(jobId);
  }, [newKey, jobId, onSeen]);

  if (questions.length === 0) return null;

  return (
    <section className="contentSection intakeSection" aria-labelledby="brief-title" data-testid="brief-section">
      <div className="sectionHeadingRow">
        <div>
          <div className="briefHeadingLine">
            <h2 id="brief-title">착수 전 질문</h2>
            {newCount > 0 && <span data-testid="brief-new-answers"><StateChip chip={{ label: `새 답 ${newCount}`, tone: "amber" }} /></span>}
          </div>
          <p className="sectionHint">
            {answered}/{questions.length} 답 받음 · {localOnly
              ? "안 받은 질문은 고객 링크에 보여요 · 고객은 평소 대화창으로 답해요"
              : "안 받은 질문은 고객 링크에서 바로 답할 수 있어요"}
          </p>
        </div>
        {action}
      </div>
      <ul className="intakeList">
        {questions.map((item) => (
          <li key={item.id} className="briefItem">
            <button
              type="button"
              className="intakeToggle"
              data-received={Boolean(item.answeredAt)}
              aria-pressed={Boolean(item.answeredAt)}
              onClick={() => onToggle(jobId, item.id)}
              disabled={!active}
              data-testid={`brief-toggle-${item.id}`}
            >
              {item.answeredAt ? <CheckCircle2 size={16} /> : <span className="intakeCircle" aria-hidden="true" />}
              <span>{item.question}</span>
              {item.answeredAt && <small>답 받음</small>}
            </button>
            {/* 고객이 링크에서 보낸 답. 고쳐 쓰는 칸이 아니라 읽기만 하고(줄바꿈 유지), 아래 작업자 메모 칸과 따로 둔다. */}
            {typeof item.customerAnswer === "string" && item.customerAnswer.trim() !== "" && (
              <div className="revisionLogBody" data-testid={`brief-customer-answer-${item.id}`}>
                <p className="sectionHint">{customerAnswerMeta(item.customerAnsweredAt)}</p>
                <p className="briefCustomerAnswerText" data-testid={`brief-customer-answer-text-${item.id}`}>{Array.from(item.customerAnswer).slice(0, BRIEF_ANSWER_MAX).join("")}</p>
                {onClearAnswer && (
                  <button
                    type="button"
                    className="textOnlyButton revisionRevertButton"
                    onClick={() => {
                      if (window.confirm(CLEAR_ANSWER_CONFIRM)) onClearAnswer(jobId, item.id);
                    }}
                    data-testid={`brief-clear-answer-${item.id}`}
                  >
                    답 지우기
                  </button>
                )}
              </div>
            )}
            <BriefNoteInput
              key={item.id}
              initial={item.note ?? ""}
              disabled={!active}
              label={`${item.question} 답 메모`}
              testId={`brief-note-${item.id}`}
              onCommit={(note) => onNote(jobId, item.id, note)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "고객이 링크에서 답함 · 12월 8일". 시각을 모르면 날짜를 뺀다. */
function customerAnswerMeta(answeredAt: string | undefined): string {
  const date = customerCompletedLabel(answeredAt);
  return date ? `고객이 링크에서 답함 · ${date}` : "고객이 링크에서 답함";
}

/**
 * 입력 중에는 저장하지 않고, 칸을 벗어날 때 바뀐 경우에만 저장한다.
 * 다른 기기가 같은 질문의 메모를 저장해도, 이 칸에서 쓰는 중이면 쓰던 글을 덮어쓰지 않는다(칸을 새로 만들지 않음).
 */
function BriefNoteInput({
  initial,
  disabled,
  label,
  testId,
  onCommit,
}: {
  initial: string;
  disabled: boolean;
  label: string;
  testId: string;
  onCommit: (note: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [syncedInitial, setSyncedInitial] = useState(initial);
  const [dirty, setDirty] = useState(false);
  // 저장된 메모가 바뀌었고 이 칸에서 고치는 중이 아니면 새 값을 보여 준다.
  if (initial !== syncedInitial) {
    setSyncedInitial(initial);
    if (!dirty) setValue(initial);
  }
  return (
    <input
      className="briefNote"
      value={value}
      maxLength={300}
      placeholder="답 메모(선택)"
      aria-label={label}
      disabled={disabled}
      onChange={(event) => {
        setValue(event.target.value);
        setDirty(true);
      }}
      onBlur={() => {
        setDirty(false);
        if (value.trim() !== initial.trim()) onCommit(value);
      }}
      data-testid={testId}
    />
  );
}
