import { describe, expect, it } from "vitest";

import {
  answerBriefQuestions,
  BRIEF_ANSWER_MAX,
  BRIEF_NOTE_MAX,
  clearBriefCustomerAnswer,
  composeJob,
  DEFAULT_BRIEF_QUESTIONS,
  DomainValidationError,
  markBriefAnswersSeen,
  newBriefAnswerCount,
  normalizeBriefQuestions,
  pendingBriefQuestionLabels,
  pendingBriefQuestions,
  setBriefQuestionNote,
  toggleBriefQuestion,
  type Job,
  type PackageTemplate,
} from "@/lib/domain";

const template: PackageTemplate = {
  id: "pkg_brief",
  name: "질문 패키지",
  price: 300_000,
  estimatedCost: 0,
  durationDays: 3,
  revisionLimit: 1,
  tasks: [{ taskKey: "start", title: "시작", relativeDay: 0, order: 0 }],
  briefQuestions: ["하고 싶은 일은?", "참고 예시는?"],
};

function job(overrides: Partial<PackageTemplate> = {}) {
  return composeJob({ jobId: "job_b", clientLabel: "고객", startDate: "2026-11-02", package: { ...template, ...overrides }, now: "2026-11-02T00:00:00.000Z" });
}

describe("착수 전 질문", () => {
  it("빈 줄·중복을 빼고 질문은 80자, 목록은 5개까지 남긴다", () => {
    const long = "가".repeat(90);
    expect(normalizeBriefQuestions([" 하나 ", "", "하나", "둘", long, "넷", "다섯", "여섯", 7])).toEqual(["하나", "둘", "가".repeat(80), "넷", "다섯"]);
    expect(normalizeBriefQuestions("문자열")).toEqual([]);
  });

  it("기본 질문 3개는 업무 용어 없이 목적·예시·넣고 뺄 것을 묻고, 각각 80자 안이다", () => {
    expect(DEFAULT_BRIEF_QUESTIONS).toHaveLength(3);
    expect(DEFAULT_BRIEF_QUESTIONS.every((question) => question.length <= 80)).toBe(true);
    expect(normalizeBriefQuestions([...DEFAULT_BRIEF_QUESTIONS])).toEqual([...DEFAULT_BRIEF_QUESTIONS]);
  });

  it("일감을 만들 때 패키지 질문을 복사하고, 질문이 없으면 칸을 만들지 않는다", () => {
    expect(job().briefQuestions).toEqual([
      { id: "job_b_brief_1", question: "하고 싶은 일은?" },
      { id: "job_b_brief_2", question: "참고 예시는?" },
    ]);
    expect("briefQuestions" in job({ briefQuestions: undefined })).toBe(false);
  });

  it("답 받음을 체크하면 남은 질문에서 빠지고, 다시 누르면 돌아오며 메모는 그대로다", () => {
    let current = setBriefQuestionNote(job(), "job_b_brief_1", " 예약 받기 ", "2026-11-02T01:00:00.000Z");
    current = toggleBriefQuestion(current, "job_b_brief_1", "2026-11-02T02:00:00.000Z");
    expect(pendingBriefQuestions(current)).toEqual(["참고 예시는?"]);
    expect(current.briefQuestions?.[0]).toEqual({ id: "job_b_brief_1", question: "하고 싶은 일은?", note: "예약 받기", answeredAt: "2026-11-02T02:00:00.000Z" });
    current = toggleBriefQuestion(current, "job_b_brief_1", "2026-11-02T03:00:00.000Z");
    expect(pendingBriefQuestions(current)).toEqual(["하고 싶은 일은?", "참고 예시는?"]);
    expect(current.briefQuestions?.[0]).toEqual({ id: "job_b_brief_1", question: "하고 싶은 일은?", note: "예약 받기" });
  });

  it("메모는 300자로 자르고, 비우면 지우고, 없는 질문은 건드리지 않는다", () => {
    const base = job();
    const long = setBriefQuestionNote(base, "job_b_brief_2", "나".repeat(400));
    expect(long.briefQuestions?.[1].note).toHaveLength(BRIEF_NOTE_MAX);
    expect(setBriefQuestionNote(long, "job_b_brief_2", "  ").briefQuestions?.[1]).toEqual({ id: "job_b_brief_2", question: "참고 예시는?" });
    expect(setBriefQuestionNote(base, "없는_질문", "메모")).toBe(base);
    expect(toggleBriefQuestion(base, "없는_질문")).toBe(base);
  });

  // 2026-12-07: 고객 링크(로컬·체험 모드)에 보일 남은 질문. 서버 get_workspace_revision_view의 brief_pending과 같은 규칙이다.
  it("고객 링크용 남은 질문은 답 안 받은 질문 글만 순서대로 5개·각 80자까지, 메모·빈 글·글이 아닌 값은 뺀다", () => {
    const current = {
      briefQuestions: [
        { id: "q1", question: "첫 질문", note: "작업자만 보는 메모" },
        { id: "q2", question: "답 받은 질문", answeredAt: "2026-11-02T02:00:00.000Z" },
        { id: "q3", question: "   " },
        { id: "q4", question: 7 },
        { id: "q5", question: ` ${"가".repeat(90)} ` },
        { id: "q6", question: "셋째" },
        { id: "q7", question: "넷째", answeredAt: "" },
        { id: "q8", question: "다섯째" },
        { id: "q9", question: "여섯째" },
      ],
    } as unknown as Pick<Job, "briefQuestions">;
    const labels = pendingBriefQuestionLabels(current);
    expect(labels).toEqual(["첫 질문", "가".repeat(80), "셋째", "넷째", "다섯째"]);
    expect(JSON.stringify(labels)).not.toMatch(/메모|q1|답 받은/);
  });

  it("답 받음을 체크하면 고객 링크용 남은 질문에서도 빠지고, 질문이 없는 옛 일감은 빈 목록이다", () => {
    expect(pendingBriefQuestionLabels(job())).toEqual(["하고 싶은 일은?", "참고 예시는?"]);
    expect(pendingBriefQuestionLabels(toggleBriefQuestion(job(), "job_b_brief_1"))).toEqual(["참고 예시는?"]);
    expect(pendingBriefQuestionLabels(job({ briefQuestions: undefined }))).toEqual([]);
  });

  it("답 받은 시각이 글이 아닌 값(false·0)이어도 서버처럼 답 받은 것으로 본다", () => {
    const current = {
      briefQuestions: [
        { id: "a", question: "거짓 값", answeredAt: false },
        { id: "b", question: "숫자 값", answeredAt: 0 },
        { id: "c", question: "빈 글", answeredAt: "" },
        { id: "d", question: "없음", answeredAt: null },
      ],
    } as unknown as Pick<Job, "briefQuestions">;
    expect(pendingBriefQuestionLabels(current)).toEqual(["빈 글", "없음"]);
  });
});

// 2026-12-08: 고객 링크에서 바로 답하기(2단계). 서버 submit_workspace_brief_answers와 같은 규칙으로 로컬·체험 모드 일감에 적는다.
describe("고객 링크에서 받은 착수 전 질문 답", () => {
  const now = "2026-11-03T01:00:00.000Z";

  it("보낸 질문 글로 아직 답 안 받은 질문을 찾아 답·답한 시각·답 받은 시각을 적고, 메모·다른 질문은 그대로 둔다", () => {
    const base = setBriefQuestionNote(job(), "job_b_brief_1", "작업자 메모", "2026-11-02T01:00:00.000Z");
    const result = answerBriefQuestions(base, [{ question: "하고 싶은 일은?", answer: "  예약 받기  " }], now);
    expect(result.answered).toBe(1);
    expect(result.job.briefQuestions).toEqual([
      { id: "job_b_brief_1", question: "하고 싶은 일은?", note: "작업자 메모", customerAnswer: "예약 받기", customerAnsweredAt: now, answeredAt: now },
      { id: "job_b_brief_2", question: "참고 예시는?" },
    ]);
    expect(result.job.updatedAt).toBe(now);
    // 답한 질문은 고객 링크·카톡 문구의 남은 질문에서 빠진다.
    expect(pendingBriefQuestionLabels(result.job)).toEqual(["참고 예시는?"]);
    expect(pendingBriefQuestions(result.job)).toEqual(["참고 예시는?"]);
  });

  it("고객 화면처럼 앞뒤 공백을 빼고 80자로 자른 질문 글로 찾는다", () => {
    const current = {
      ...job(),
      briefQuestions: [{ id: "long", question: ` ${"가".repeat(90)} ` }],
    } as Job;
    const result = answerBriefQuestions(current, [{ question: "가".repeat(80), answer: "긴 질문 답" }], now);
    expect(result.answered).toBe(1);
    expect(result.job.briefQuestions?.[0]).toMatchObject({ question: ` ${"가".repeat(90)} `, customerAnswer: "긴 질문 답" });
  });

  it("없는 질문·이미 답 받은 질문은 건너뛰고 적은 개수만 돌려주며, 하나도 못 적으면 일감을 그대로 돌려준다", () => {
    const answered = toggleBriefQuestion(job(), "job_b_brief_2", "2026-11-02T02:00:00.000Z");
    const none = answerBriefQuestions(answered, [{ question: "없는 질문", answer: "답" }, { question: "참고 예시는?", answer: "덮어쓰면 안 됨" }], now);
    expect(none.answered).toBe(0);
    expect(none.job).toBe(answered);

    const partial = answerBriefQuestions(answered, [{ question: "없는 질문", answer: "답" }, { question: "하고 싶은 일은?", answer: "예약" }], now);
    expect(partial.answered).toBe(1);
    expect(partial.job.briefQuestions?.[1]).toEqual({ id: "job_b_brief_2", question: "참고 예시는?", answeredAt: "2026-11-02T02:00:00.000Z" });
  });

  it("답 받음을 풀어도 고객 답은 남고, 고객이 다시 답하면 새 답이 덮어쓴다", () => {
    const first = answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: "예약" }], now).job;
    const reopened = toggleBriefQuestion(first, "job_b_brief_1", "2026-11-03T02:00:00.000Z");
    expect(reopened.briefQuestions?.[0]).toEqual({ id: "job_b_brief_1", question: "하고 싶은 일은?", customerAnswer: "예약", customerAnsweredAt: now });
    expect(pendingBriefQuestionLabels(reopened)).toEqual(["하고 싶은 일은?", "참고 예시는?"]);
    // 메모를 바꿔도 고객 답은 지워지지 않는다.
    expect(setBriefQuestionNote(reopened, "job_b_brief_1", "메모").briefQuestions?.[0]).toMatchObject({ customerAnswer: "예약", note: "메모" });

    const later = "2026-11-04T00:00:00.000Z";
    const again = answerBriefQuestions(reopened, [{ question: "하고 싶은 일은?", answer: "예약과 소개" }], later).job;
    expect(again.briefQuestions?.[0]).toEqual({ id: "job_b_brief_1", question: "하고 싶은 일은?", customerAnswer: "예약과 소개", customerAnsweredAt: later, answeredAt: later });
  });

  it("같은 질문 글을 두 번 보내면 두 번째는 건너뛴다", () => {
    const result = answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: "첫 답" }, { question: "하고 싶은 일은?", answer: "둘째 답" }], now);
    expect(result.answered).toBe(1);
    expect(result.job.briefQuestions?.[0].customerAnswer).toBe("첫 답");
  });

  it.each([
    ["배열이 아님", { question: "하고 싶은 일은?", answer: "답" }],
    ["빈 배열", []],
    ["5개 초과", Array.from({ length: 6 }, (_, index) => ({ question: "하고 싶은 일은?", answer: `답 ${index}` }))],
    ["빈 답", [{ question: "하고 싶은 일은?", answer: "   " }]],
    ["500자 초과", [{ question: "하고 싶은 일은?", answer: "나".repeat(501) }]],
    ["글이 아닌 답", [{ question: "하고 싶은 일은?", answer: 7 }]],
    ["글이 아닌 질문", [{ question: 7, answer: "답" }]],
    ["200자 넘는 질문", [{ question: "라".repeat(201), answer: "답" }]],
  ])("입력 모양이 틀리면(%s) 서버처럼 거절한다", (_, answers) => {
    expect(() => answerBriefQuestions(job(), answers, now)).toThrowError(DomainValidationError);
  });

  it("답은 500자까지 받는다", () => {
    const result = answerBriefQuestions(job(), [{ question: "참고 예시는?", answer: "나".repeat(BRIEF_ANSWER_MAX) }], now);
    expect(result.job.briefQuestions?.[1].customerAnswer).toHaveLength(500);
  });

  // 2026-12-08 리뷰 반영: 서버와 같은 다듬기·글자 수(코드포인트) 규칙.
  it("보이는 글자가 없는 답(NBSP·전각 공백·폭 없는 공백뿐)은 거절하고, 글 방향 제어 문자는 지워서 적는다", () => {
    expect(() => answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: " 　​" }], now)).toThrowError(DomainValidationError);
    expect(() => answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: "‮⁦" }], now)).toThrowError(DomainValidationError);
    const result = answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: "‮예약‬ 받기　" }], now);
    expect(result.job.briefQuestions?.[0].customerAnswer).toBe("예약 받기");
  });

  it("글자 수는 코드포인트로 센다: 이모지 500개는 받고 501개는 거절한다. 질문 글 200자도 코드포인트다", () => {
    const emoji = "\u{1F600}";
    expect(answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: emoji.repeat(500) }], now).answered).toBe(1);
    expect(() => answerBriefQuestions(job(), [{ question: "하고 싶은 일은?", answer: emoji.repeat(501) }], now)).toThrowError(DomainValidationError);
    expect(answerBriefQuestions(job(), [{ question: emoji.repeat(200), answer: "답" }], now).answered).toBe(0);
    expect(() => answerBriefQuestions(job(), [{ question: emoji.repeat(201), answer: "답" }], now)).toThrowError(DomainValidationError);
  });

  it("80째 글자가 공백이라 고객 화면 글 끝에 공백이 남아도, 그 글을 그대로 보내면 찾는다(서버 1단계 규칙: 보통 공백만 빼고 80자)", () => {
    const current = { ...job(), briefQuestions: [{ id: "edge", question: `${"가".repeat(79)} 나나` }, { id: "tab", question: "\t탭\t" }] } as Job;
    const labels = pendingBriefQuestionLabels(current);
    expect(labels).toEqual([`${"가".repeat(79)} `, "\t탭\t"]);
    const result = answerBriefQuestions(current, labels.map((question) => ({ question, answer: "답" })), now);
    expect(result.answered).toBe(2);
  });
});

// 2026-12-08: 제작자가 고객 답을 지우는 수단과 '새 답' 표시.
describe("고객 링크 답 지우기·새 답", () => {
  const at = "2026-11-03T01:00:00.000Z";
  const answeredJob = () => answerBriefQuestions(setBriefQuestionNote(job(), "job_b_brief_1", "메모", "2026-11-02T01:00:00.000Z"), [{ question: "하고 싶은 일은?", answer: "예약" }], at).job;

  it("답 지우기: 답 글·답한 시각을 지우고 '답 받음'·메모는 그대로 두며, 지운 답의 시각만 따로 남긴다", () => {
    const cleared = clearBriefCustomerAnswer(answeredJob(), "job_b_brief_1", "2026-11-03T05:00:00.000Z");
    expect(cleared.briefQuestions?.[0]).toEqual({ id: "job_b_brief_1", question: "하고 싶은 일은?", note: "메모", answeredAt: at, clearedCustomerAnsweredAt: at });
    expect(cleared.updatedAt).toBe("2026-11-03T05:00:00.000Z");
    // 지울 답이 없으면 같은 일감을 돌려준다.
    expect(clearBriefCustomerAnswer(cleared, "job_b_brief_1")).toBe(cleared);
    expect(clearBriefCustomerAnswer(cleared, "없는 질문")).toBe(cleared);
  });

  it("지운 뒤 고객이 다시 답하면(작업자가 '답 받음'을 푼 뒤) 새 답이 적힌다", () => {
    const cleared = clearBriefCustomerAnswer(answeredJob(), "job_b_brief_1");
    const reopened = toggleBriefQuestion(cleared, "job_b_brief_1", "2026-11-03T06:00:00.000Z");
    const later = "2026-11-04T00:00:00.000Z";
    const again = answerBriefQuestions(reopened, [{ question: "하고 싶은 일은?", answer: "새 답" }], later).job;
    expect(again.briefQuestions?.[0]).toMatchObject({ customerAnswer: "새 답", customerAnsweredAt: later, answeredAt: later });
  });

  it("새 답: 본 시각이 답한 시각보다 이르거나 없으면 새 답이고, 보면 답한 시각으로 적어 새 답이 아니게 된다", () => {
    const answered = answeredJob();
    expect(newBriefAnswerCount(answered)).toBe(1);
    expect(newBriefAnswerCount(job())).toBe(0);
    const seen = markBriefAnswersSeen(answered);
    expect(seen.briefQuestions?.[0]).toMatchObject({ customerAnswerSeenAt: at });
    expect(seen.updatedAt).toBe(answered.updatedAt);
    expect(newBriefAnswerCount(seen)).toBe(0);
    // 이미 다 봤으면 같은 일감을 돌려준다(저장을 다시 부르지 않게).
    expect(markBriefAnswersSeen(seen)).toBe(seen);
    // 고객이 다시 답하면 다시 새 답이다.
    const reopened = toggleBriefQuestion(seen, "job_b_brief_1", "2026-11-03T02:00:00.000Z");
    const again = answerBriefQuestions(reopened, [{ question: "하고 싶은 일은?", answer: "다시" }], "2026-11-05T00:00:00.000Z").job;
    expect(newBriefAnswerCount(again)).toBe(1);
    // 지운 답은 새 답으로 세지 않는다.
    expect(newBriefAnswerCount(clearBriefCustomerAnswer(answered, "job_b_brief_1"))).toBe(0);
  });
});
