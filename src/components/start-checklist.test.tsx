import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { StartChecklist } from "./start-checklist";

function renderWithNote(note: string | undefined, onNote = vi.fn()) {
  const props = {
    jobId: "job_x",
    active: true,
    onToggle: vi.fn(),
    onNote,
  };
  const view = render(<StartChecklist {...props} questions={[{ id: "q1", question: "참고 예시가 있나요?", ...(note ? { note } : {}) }]} />);
  const rerenderWithNote = (next: string) =>
    view.rerender(<StartChecklist {...props} questions={[{ id: "q1", question: "참고 예시가 있나요?", note: next }]} />);
  return { onNote, rerenderWithNote };
}

// Codex PR #27 검토 P2: 다른 기기가 같은 질문의 메모를 저장해도, 이 칸에서 쓰던 글이 사라지면 안 된다.
describe("착수 전 질문 메모 칸", () => {
  it("쓰는 중에 다른 기기의 메모가 들어와도 쓰던 글과 칸을 그대로 두고, 칸을 벗어날 때 쓰던 글을 저장한다", () => {
    const { onNote, rerenderWithNote } = renderWithNote("처음 메모");
    const input = screen.getByTestId("brief-note-q1");
    input.focus();
    fireEvent.change(input, { target: { value: "쓰는 중인 메모" } });
    rerenderWithNote("다른 기기 메모");
    const after = screen.getByTestId("brief-note-q1");
    expect(after).toBe(input);
    expect(after).toHaveValue("쓰는 중인 메모");
    expect(after).toHaveFocus();
    fireEvent.blur(after);
    expect(onNote).toHaveBeenCalledWith("job_x", "q1", "쓰는 중인 메모");
  });

  it("쓰는 중이 아니면 다른 기기의 새 메모를 그대로 보여 주고 저장하지 않는다", () => {
    const { onNote, rerenderWithNote } = renderWithNote("처음 메모");
    rerenderWithNote("다른 기기 메모");
    expect(screen.getByTestId("brief-note-q1")).toHaveValue("다른 기기 메모");
    fireEvent.blur(screen.getByTestId("brief-note-q1"));
    expect(onNote).not.toHaveBeenCalled();
  });
});

// 2026-12-08: 고객이 링크에서 보낸 답을 제작자 화면 질문 아래에 읽기 전용으로 보인다.
describe("착수 전 질문: 고객이 링크에서 보낸 답", () => {
  const props = { jobId: "job_x", active: true, onToggle: vi.fn(), onNote: vi.fn() };
  const at = "2026-12-08T03:00:00.000Z";

  it("질문 아래에 고객 답을 읽기 전용 글로 보이고 '고객이 링크에서 답함 · 날짜'를 붙이며, 제작자 메모 칸과 따로 둔다", () => {
    render(<StartChecklist {...props} questions={[
      { id: "q1", question: "하고 싶은 일은?", note: "전화로 들은 것", customerAnswer: "예약 받기", customerAnsweredAt: at, answeredAt: at },
      { id: "q2", question: "참고 예시는?" },
    ]} />);
    const answer = screen.getByTestId("brief-customer-answer-q1");
    expect(answer).toHaveTextContent("고객이 링크에서 답함 · 12월 8일");
    expect(answer).toHaveTextContent("예약 받기");
    // 고쳐 쓸 수 있는 칸이 아니고, 메모 칸 값과 섞이지 않는다.
    expect(answer.querySelector("input, textarea")).toBeNull();
    expect(screen.getByTestId("brief-note-q1")).toHaveValue("전화로 들은 것");
    expect(screen.queryByTestId("brief-customer-answer-q2")).not.toBeInTheDocument();
    // 순서: 질문(답 받음 체크) → 고객 답 → 메모 칸.
    const toggle = screen.getByTestId("brief-toggle-q1");
    expect(toggle.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(answer.compareDocumentPosition(screen.getByTestId("brief-note-q1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("'답 받음'을 풀어도(답 받은 시각 없음) 고객 답은 계속 보인다", () => {
    render(<StartChecklist {...props} questions={[{ id: "q1", question: "하고 싶은 일은?", customerAnswer: "예약 받기", customerAnsweredAt: at }]} />);
    expect(screen.getByTestId("brief-toggle-q1")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("brief-customer-answer-q1")).toHaveTextContent("예약 받기");
  });

  it("구획 안내는 안 받은 질문에 고객 링크에서 바로 답할 수 있다고 쓴다", () => {
    render(<StartChecklist {...props} questions={[{ id: "q1", question: "하고 싶은 일은?" }]} />);
    expect(screen.getByTestId("brief-section")).toHaveTextContent("0/1 답 받음 · 안 받은 질문은 고객 링크에서 바로 답할 수 있어요");
  });

  // 리뷰 반영: 이 브라우저 저장 모드의 링크는 다른 기기의 고객이 열 수 없다.
  it("이 브라우저 저장 모드에서는 링크에서 바로 답한다고 쓰지 않고 1단계 안내를 쓴다", () => {
    render(<StartChecklist {...props} localOnly questions={[{ id: "q1", question: "하고 싶은 일은?" }]} />);
    const section = screen.getByTestId("brief-section");
    expect(section).toHaveTextContent("0/1 답 받음 · 안 받은 질문은 고객 링크에 보여요 · 고객은 평소 대화창으로 답해요");
    expect(section).not.toHaveTextContent("바로 답할 수 있어요");
  });

  it("고객 답의 줄바꿈을 그대로 보이게 줄바꿈 유지 클래스를 쓴다", () => {
    render(<StartChecklist {...props} questions={[{ id: "q1", question: "하고 싶은 일은?", customerAnswer: "첫 줄\n둘째 줄", customerAnsweredAt: at, answeredAt: at }]} />);
    const text = screen.getByTestId("brief-customer-answer-text-q1");
    expect(text.textContent).toBe("첫 줄\n둘째 줄");
    expect(text).toHaveClass("briefCustomerAnswerText");
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    expect(css).toMatch(/\.briefCustomerAnswerText\s*\{[^}]*white-space:\s*pre-wrap/);
  });
});

// 2026-12-08: 제작자가 고객 답을 지우는 수단(개인정보)과 '새 답' 표시.
describe("착수 전 질문: 답 지우기·새 답", () => {
  const at = "2026-12-08T03:00:00.000Z";
  const answered = { id: "q1", question: "하고 싶은 일은?", customerAnswer: "예약 받기", customerAnsweredAt: at, answeredAt: at };

  it("고객 답 옆 '답 지우기'는 한 번 확인한 뒤에만 지운다", () => {
    const onClearAnswer = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<StartChecklist jobId="job_x" active onToggle={vi.fn()} onNote={vi.fn()} onClearAnswer={onClearAnswer} questions={[answered, { id: "q2", question: "참고 예시는?" }]} />);
    expect(screen.queryByTestId("brief-clear-answer-q2")).not.toBeInTheDocument();
    const clear = screen.getByTestId("brief-clear-answer-q1");
    expect(clear).toHaveTextContent("답 지우기");
    fireEvent.click(clear);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain("되돌릴 수 없어요");
    expect(onClearAnswer).not.toHaveBeenCalled();
    fireEvent.click(clear);
    expect(onClearAnswer).toHaveBeenCalledWith("job_x", "q1");
    confirm.mockRestore();
  });

  it("완료한 일감에서도 답을 지울 수 있다(개인정보를 지우는 수단)", () => {
    const onClearAnswer = vi.fn();
    render(<StartChecklist jobId="job_x" active={false} onToggle={vi.fn()} onNote={vi.fn()} onClearAnswer={onClearAnswer} questions={[answered]} />);
    expect(screen.getByTestId("brief-clear-answer-q1")).toBeEnabled();
  });

  it("아직 보지 않은 고객 답이 있으면 구획 제목 옆에 '새 답 N'을 보이고 본 것으로 적으며, 이번에 보는 동안에는 표시를 둔다", () => {
    const onSeen = vi.fn();
    const base = { jobId: "job_x", active: true, onToggle: vi.fn(), onNote: vi.fn(), onSeen };
    const second = { id: "q2", question: "참고 예시는?", customerAnswer: "없음", customerAnsweredAt: at, answeredAt: at };
    const view = render(<StartChecklist {...base} questions={[answered, second, { id: "q3", question: "꼭 넣을 것은?" }]} />);
    const heading = screen.getByRole("heading", { name: "착수 전 질문" });
    expect(screen.getByTestId("brief-new-answers")).toHaveTextContent("새 답 2");
    expect(heading.parentElement).toContainElement(screen.getByTestId("brief-new-answers"));
    expect(onSeen).toHaveBeenCalledWith("job_x");
    // 본 것으로 적혀 다시 그려져도 이번 방문에는 표시가 남는다.
    view.rerender(<StartChecklist {...base} questions={[{ ...answered, customerAnswerSeenAt: at }, { ...second, customerAnswerSeenAt: at }]} />);
    expect(screen.getByTestId("brief-new-answers")).toHaveTextContent("새 답 2");
    view.unmount();

    // 다음에 열면 본 답은 새 답이 아니다.
    onSeen.mockClear();
    render(<StartChecklist {...base} questions={[{ ...answered, customerAnswerSeenAt: at }]} />);
    expect(screen.queryByTestId("brief-new-answers")).not.toBeInTheDocument();
    expect(onSeen).not.toHaveBeenCalled();
  });
});
