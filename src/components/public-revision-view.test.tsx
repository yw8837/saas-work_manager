import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PublicRevisionCompleted, PublicRevisionUnavailable, PublicRevisionView, SHORT_REQUEST_MESSAGE } from "./public-revision-view";

const revision = { included: 3, used: 1, remaining: 2 };

describe("고객 링크 화면", () => {
  it("맨 위에 입력칸으로 바로 가는 링크가 있고, 입력 폼과 연결된다", () => {
    render(<PublicRevisionView title="브랜드 사이트" packageName="Standard" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    const jump = screen.getByRole("link", { name: "수정 요청 바로 남기기" });
    const target = jump.getAttribute("href")?.replace("#", "") ?? "";
    expect(target).not.toBe("");
    expect(document.getElementById(target)?.tagName).toBe("FORM");
  });

  it("실제 링크(서버가 주는 값만): 남은 수정을 큰 숫자로, 작업자 이름·마감·단계는 그리지 않는다", () => {
    render(<PublicRevisionView title="브랜드 사이트" packageName="Standard" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByTestId("revision-remaining")).toHaveTextContent("2");
    expect(screen.getByText("전체 3회 중 1회 사용")).toBeInTheDocument();
    expect(screen.queryByTestId("revision-worker")).not.toBeInTheDocument();
    expect(screen.queryByTestId("revision-due")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "진행 단계" })).not.toBeInTheDocument();
    // 금액·연락처는 이 화면에 들어올 자리가 없다.
    expect(document.body.textContent).not.toMatch(/₩|\d원|010-/);
  });

  // 서버가 주는 기본 제목은 이미 "고객 · 패키지" 모양이라, 맨 위 줄에 패키지 이름이 두 번 붙으면 안 된다.
  it("제목이 패키지 이름으로 끝나면 맨 위 줄에 패키지 이름을 한 번만 보여 준다", () => {
    const { unmount } = render(<PublicRevisionView title="카페 모라 · Basic 홈페이지" packageName="Basic 홈페이지" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByText("카페 모라 · Basic 홈페이지")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Basic 홈페이지 · Basic 홈페이지");
    unmount();

    // 제목이 패키지 이름과 같아도 한 번만.
    const same = render(<PublicRevisionView title="Basic 홈페이지" packageName="Basic 홈페이지" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByText("Basic 홈페이지")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Basic 홈페이지 · Basic 홈페이지");
    same.unmount();

    // 제목이 패키지 이름으로 안 끝나면 지금처럼 "제목 · 패키지".
    render(<PublicRevisionView title="브랜드 사이트" packageName="Standard" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByText("브랜드 사이트 · Standard")).toBeInTheDocument();
  });

  it("값을 받으면 작업자 이름·마감·진행 단계 칩(지금 단계 글자 표시)을 그린다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} workerName="샘플 스튜디오" dueLabel="5일 남음" stage={2} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByTestId("revision-worker")).toHaveTextContent("샘플 스튜디오");
    expect(screen.getByTestId("revision-due")).toHaveTextContent("5일 남음");
    const steps = within(screen.getByRole("list", { name: "진행 단계" })).getAllByRole("listitem");
    expect(steps.map((item) => item.getAttribute("data-state"))).toEqual(["done", "done", "current", "todo", "todo"]);
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(steps[2]).toHaveTextContent("시안 확인지금");
  });

  // 5번: 'Standard 홈페이지'가 대문자 변환 CSS(.pageEyebrow) 때문에 'STANDARD 홈페이지'로 보였다.
  it("맨 위 '고객 · 패키지' 줄은 대문자로 바꾸는 꾸밈 글자 클래스를 쓰지 않고, 그 줄 CSS도 대문자 변환이 없다", () => {
    render(<PublicRevisionView title="카페 모라" packageName="Standard 홈페이지" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    const line = screen.getByText("카페 모라 · Standard 홈페이지");
    expect(line).not.toHaveClass("pageEyebrow");
    expect(line).toHaveClass("publicRevisionTitleLine");
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const rule = /\.publicRevisionTitleLine\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toMatch(/uppercase/);
  });

  // 3번: 시안을 보기 전(자료 받는 중·작업 중)에는 수정 요청을 서두르지 않게 안내한다.
  it.each([
    [0, true],
    [1, true],
    [2, false],
    [3, false],
  ])("단계 %i에서 시안 전 안내 표시 = %s", (stage, shown) => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} stage={stage as 0 | 1 | 2 | 3} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const notice = screen.queryByTestId("revision-before-draft");
    if (shown) expect(notice).toHaveTextContent("수정은 시안을 보신 뒤 남겨 주세요");
    else expect(notice).not.toBeInTheDocument();
  });

  it("단계를 모르면(옛 서버) 시안 전 안내를 그리지 않는다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("revision-before-draft")).not.toBeInTheDocument();
  });

  it("받을 자료가 남은 단계(자료 받는 중)를 첫 칩으로 보여 준다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} stage={0} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const current = within(screen.getByRole("list", { name: "진행 단계" })).getAllByRole("listitem")[0];
    expect(current).toHaveAttribute("aria-current", "step");
    expect(current).toHaveTextContent("자료 받는 중지금");
  });

  // 4번: 확인 대기가 남은 포함 수정보다 많으면, 넘는 건수는 추가 작업이 될 수 있다고 미리 알린다.
  it("확인 대기가 남은 수정보다 많으면 한 줄로 알리고, 같거나 적으면 그리지 않는다", () => {
    const { unmount } = render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 1, used: 0, remaining: 1, pending: 2 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByTestId("revision-pending-over")).toHaveTextContent("확인 대기 2건 · 남은 포함 수정 1회라 1건은 추가 작업이 될 수 있어요");
    unmount();
    render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 3, used: 0, remaining: 3, pending: 2 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("revision-pending-over")).not.toBeInTheDocument();
  });

  it("접수 뒤 화면에도 확인 대기가 남은 수정보다 많다는 한 줄을 보여 준다", async () => {
    const view = render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 1, used: 0, remaining: 1, pending: 1 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn().mockResolvedValue("pending")} />);
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "두 번째 요청" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument());
    // 넘겨주는 쪽이 접수 뒤 숫자를 새로 넘긴다(대기 2건).
    view.rerender(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 1, used: 0, remaining: 1, pending: 2 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(within(screen.getByTestId("revision-next-step")).getByTestId("revision-pending-over")).toHaveTextContent("1건은 추가 작업이 될 수 있어요");
  });

  // 2번: 고객이 남긴 요청이 어떻게 처리됐는지 보여 준다. 원문만, 작업자 메모·내부 분류명은 없다.
  it("남긴 요청 목록을 상태와 함께 보여 준다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} requests={[
      { status: "pending", submittedAt: "2026-11-03T05:00:00.000Z", body: "메인 문구를 바꿔 주세요" },
      { status: "done", sequence: 2, submittedAt: "2026-11-02T05:00:00.000Z", body: "사진을 밝게" },
      { status: "extra", submittedAt: "2026-11-01T05:00:00.000Z", body: "페이지를 하나 더" },
      { status: "rejected", submittedAt: "2026-10-31T05:00:00.000Z", body: "가격이 얼마예요?" },
    ]} />);
    const list = screen.getByRole("list", { name: "남기신 요청" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("접수됨");
    expect(items[0]).toHaveTextContent("확인 대기");
    expect(items[0]).toHaveTextContent("11월 3일");
    expect(items[0]).toHaveTextContent("메인 문구를 바꿔 주세요");
    expect(items[1]).toHaveTextContent("반영됨");
    expect(items[1]).toHaveTextContent("수정 완료 2회차");
    expect(items[2]).toHaveTextContent("추가 작업 검토");
    expect(items[3]).toHaveTextContent("반려");
    expect(document.body).not.toHaveTextContent(/extra_scope|pending|rejected/);
  });

  it("남긴 요청이 없거나 모르면 목록을 그리지 않는다", () => {
    const { unmount } = render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} requests={[]} />);
    expect(screen.queryByRole("list", { name: "남기신 요청" })).not.toBeInTheDocument();
    unmount();
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.queryByRole("list", { name: "남기신 요청" })).not.toBeInTheDocument();
  });

  it("접수 뒤 다음에 일어나는 일을 한 줄로 알려 준다", async () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 3, used: 2, remaining: 1 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn().mockResolvedValue("used")} />);
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "글자를 키워주세요" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await waitFor(() => expect(screen.getByTestId("revision-next-step")).toHaveTextContent("평소 연락하던 방법으로 답해 드려요"));
    expect(screen.getByTestId("revision-next-step")).toHaveTextContent("남은 포함 수정은 1회예요");
    expect(screen.getByRole("status")).toHaveTextContent("포함 수정 1회로 접수됐어요.");
  });

  // 수정 횟수는 접수가 아니라 작업자가 수정을 마칠 때 쓴다. 질문만 하려는 고객이 횟수를 걱정하지 않게 제출 전에 알린다.
  it("제출 전에 '먼저 접수되고 수정을 마치면 1회', 질문·답은 평소 대화창이라고 알려 준다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const notice = screen.getByTestId("revision-how-it-counts");
    expect(notice).toHaveTextContent("먼저 접수되고, 작업자가 수정을 마치면 그때 포함 수정 1회로 세요.");
    expect(notice).toHaveTextContent("질문은 평소 대화창으로 해 주시고, 답도 평소 연락하던 방법으로 드려요.");
    expect(notice).not.toHaveTextContent("접수되는 즉시");
    // 안내는 입력란보다 먼저 나온다.
    expect(notice.compareDocumentPosition(screen.getByLabelText("수정 요청 내용")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ["포함 수정을 다 쓴 링크", { included: 2, used: 2, remaining: 0 }],
    ["처음부터 포함 수정이 0회인 링크", { included: 0, used: 0, remaining: 0 }],
  ])("%s에서는 제출 전에 추가 작업으로 따로 협의한다고 알려 준다", (_, counts) => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={counts} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const notice = screen.getByTestId("revision-how-it-counts");
    expect(notice).toHaveTextContent("남은 포함 수정이 없어서, 새 요청은 작업자가 추가 작업으로 따로 협의해요.");
    expect(notice).not.toHaveTextContent("포함 수정 1회로 세요");
  });

  it("확인 대기 건수가 있으면 남은 수정 아래에 보여 주고, 없으면 그리지 않는다", () => {
    const { unmount } = render(<PublicRevisionView title="로고" packageName="Standard" revision={{ ...revision, pending: 2 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.getByTestId("revision-pending")).toHaveTextContent("확인 대기 2건");
    unmount();
    render(<PublicRevisionView title="로고" packageName="Standard" revision={{ ...revision, pending: 0 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("revision-pending")).not.toBeInTheDocument();
  });

  it("아직 받지 못한 시작 전 자료를 이름만 목록으로 보여 주고, 비어 있으면 그리지 않는다", () => {
    const { unmount } = render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} intakePending={["참고 이미지 2~3장", "원하는 색"]} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const intake = screen.getByTestId("revision-intake-pending");
    expect(within(intake).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["참고 이미지 2~3장", "원하는 색"]);
    expect(intake).toHaveTextContent("평소 대화창으로 보내 주세요.");
    unmount();
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} intakePending={[]} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("revision-intake-pending")).not.toBeInTheDocument();
  });

  it("지금 서버(확인 대기 영수증)면 '접수했고 수정을 마치면 1회'라고 알려 준다", async () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 3, used: 1, remaining: 2 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn().mockResolvedValue("pending")} />);
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "글자를 키워주세요" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("요청을 접수했어요. 작업자가 수정을 마치면 그때 포함 수정 1회로 세요."));
    expect(screen.getByTestId("revision-next-step")).toHaveTextContent("작업자가 요청을 확인하고 평소 연락하던 방법으로 답해 드려요. 남은 포함 수정은 2회예요.");
  });

  it("남은 수정이 없을 때 확인 대기로 접수되면 '1회로 센다'고 약속하지 않고 추가 작업 확인을 먼저 알려 준다", async () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={{ included: 1, used: 1, remaining: 0 }} badgeLabel="체험" footnote="안내" onSubmit={vi.fn().mockResolvedValue("pending")} />);
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "한 번 더 고쳐 주세요" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await waitFor(() => expect(screen.getByTestId("revision-next-step")).toHaveTextContent("추가 작업으로 진행할지 작업자가 먼저 확인하고 알려 드려요."));
    expect(screen.getByRole("status")).toHaveTextContent("요청을 접수했어요. 남은 포함 수정이 없어서, 추가 작업으로 진행할지 작업자가 먼저 알려 드려요.");
    expect(screen.getByRole("status")).not.toHaveTextContent("포함 수정 1회로 세요");
  });

  it("개인정보 안내는 접어 두되 문구는 그대로 있고, 방침 링크는 늘 보인다", () => {
    render(<PublicRevisionView title="로고" packageName="Standard" revision={revision} badgeLabel="체험" footnote="안내" onSubmit={vi.fn()} />);
    const notice = screen.getByRole("complementary", { name: "개인정보 처리 안내" });
    const details = notice.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    // 2026-12-08: 착수 전 질문에 링크에서 남긴 답도 저장하므로 사실대로 적는다(방침 beta.7과 같은 항목).
    expect(details).toHaveTextContent("이름·담당자명(선택), 수정 요청 원문과 접수 시각, 착수 전 질문에 남긴 답과 답한 시각을 요청 전달·처리 기록 목적으로 저장하며");
    expect(details).toHaveTextContent("민감한 내용은 적지 마세요.");
    expect(screen.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy");
    expect(details?.contains(screen.getByRole("link", { name: "개인정보처리방침" }))).toBe(false);
  });

  // 1번: 납품 뒤 링크를 열면 '사용할 수 없는 링크' 대신 완료 화면.
  it("완료된 일감: 완료 날짜와 '추가 요청은 평소 대화창으로'를 보여 주고, 요청 입력란은 없다", () => {
    render(<PublicRevisionCompleted title="카페 모라 · Standard 홈페이지" packageName="Standard 홈페이지" completedLabel="11월 3일" workerName="열매 디자인" requests={[{ status: "done", sequence: 1, submittedAt: "2026-11-02T05:00:00.000Z", body: "사진을 밝게" }]} />);
    expect(screen.getByRole("heading", { name: "작업이 완료됐어요" })).toBeInTheDocument();
    expect(screen.getByTestId("completed-date")).toHaveTextContent("11월 3일 완료");
    expect(screen.getByTestId("completed-next-step")).toHaveTextContent("추가 요청은 평소 대화창으로");
    expect(screen.getByText("카페 모라 · Standard 홈페이지")).toBeInTheDocument();
    expect(screen.getByTestId("revision-worker")).toHaveTextContent("열매 디자인");
    expect(within(screen.getByRole("list", { name: "남기신 요청" })).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByLabelText("수정 요청 내용")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("사용할 수 없는 링크");
    expect(document.body).not.toHaveTextContent("새 수정 요청 링크");
  });

  it("완료 날짜를 모르면 날짜 없이 완료 화면을 그린다", () => {
    render(<PublicRevisionCompleted title="로고" packageName="Standard" />);
    expect(screen.getByRole("heading", { name: "작업이 완료됐어요" })).toBeInTheDocument();
    expect(screen.queryByTestId("completed-date")).not.toBeInTheDocument();
  });

  it("진행 중 화면: 맨 아래에 일감체크로 만든 화면이라는 표시와 소개 링크가 있다", () => {
    render(<PublicRevisionView title="브랜드 사이트" packageName="Standard" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={vi.fn()} />);
    const line = screen.getByTestId("public-revision-made-with");
    expect(line).toHaveTextContent("이 화면은 일감체크로 만들었어요.");
    // 끝난 화면의 링크와 구분해 세도록 유입 표시가 다르다.
    expect(line.querySelector("a")).toHaveAttribute("href", "/?utm_source=client-link&utm_medium=referral&utm_campaign=revision-active");
  });

  it("꺼진 링크: 다음 행동과 소개 링크를 주고, 자물쇠는 로고 줄과 떨어져 있다", () => {
    render(<PublicRevisionUnavailable message="링크가 꺼졌거나 작업이 완료됐어요." />);
    expect(screen.getByRole("heading", { name: "사용할 수 없는 링크예요" })).toBeInTheDocument();
    expect(screen.getByTestId("unavailable-next-step")).toHaveTextContent("새 수정 요청 링크를 보내 달라고");
    expect(screen.getByRole("link", { name: "일감체크가 무엇인지 보기" })).toHaveAttribute(
      "href",
      "/?utm_source=client-link&utm_medium=referral&utm_campaign=revision-page",
    );
    const header = document.querySelector(".publicRevisionEmpty > .publicRevisionHeader");
    expect(header?.querySelector("svg.lucide-lock-keyhole")).toBeNull();
    expect(document.querySelector(".publicRevisionEmptyIcon svg")).not.toBeNull();
  });
});

describe("고객 링크 화면 — 짧은 요청(2026-11-11)", () => {
  it("공백을 빼고 두 글자가 안 되면 보내지 않고 바로 안내한다", async () => {
    const onSubmit = vi.fn();
    render(<PublicRevisionView title="브랜드 사이트" packageName="Standard" revision={revision} badgeLabel="보안 링크" footnote="안내" onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "a   " } });
    fireEvent.submit(screen.getByRole("button", { name: /요청 남기기/ }).closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent(SHORT_REQUEST_MESSAGE);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

// 2026-11-18: 카톡·전화로 말한 요청을 작업자가 직접 적으면 고객 화면 목록에도 보인다. 작업자가 적은 원문은 보이지 않는다.
describe("고객 링크 화면: 작업자가 직접 적은 요청", () => {
  const base = { title: "브랜드 사이트", packageName: "Standard", revision, badgeLabel: "보안 링크", footnote: "안내", onSubmit: vi.fn() };

  it("직접 적은 요청은 받은 경로·날짜·상태만 한 줄로 보이고, 섞이면 제목이 '요청 기록 N건'이 된다", () => {
    render(<PublicRevisionView {...base} requests={[
      { status: "done", sequence: 2, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "kakao" },
      { status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "메인 문구를 바꿔 주세요" },
      { status: "pending", submittedAt: "2026-11-16T03:00:00.000Z", source: "manual", channel: "soomgo" },
      { status: "extra", submittedAt: "2026-11-15T03:00:00.000Z", source: "manual", channel: "phone" },
      { status: "rejected", submittedAt: "2026-11-14T03:00:00.000Z", source: "manual", channel: "other" },
    ]} />);
    expect(screen.getByRole("heading", { name: "요청 기록 5건" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "남기신 요청" })).not.toBeInTheDocument();
    const items = within(screen.getByRole("list", { name: "요청 기록" })).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("카카오톡으로 주신 요청");
    expect(items[0]).toHaveTextContent("11월 18일");
    expect(items[0]).toHaveTextContent("수정 완료 2회차");
    expect(items[0]).toHaveAttribute("data-source", "manual");
    expect(items[0].querySelector(".publicRevisionRequestBody")).toBeNull();
    expect(items[1]).toHaveTextContent("메인 문구를 바꿔 주세요");
    expect(items[1]).not.toHaveAttribute("data-source");
    expect(items[2]).toHaveTextContent("숨고로 주신 요청");
    expect(items[2]).toHaveTextContent("확인 대기");
    expect(items[3]).toHaveTextContent("전화로 주신 요청");
    expect(items[3]).toHaveTextContent("추가 작업 검토");
    expect(items[4]).toHaveTextContent("다른 경로로 주신 요청");
    expect(items[4]).toHaveTextContent("반려");
    expect(document.body).not.toHaveTextContent(/manual|kakao|soomgo|other/);
  });

  it("고객이 카톡으로만 말했어도 링크를 열면 기록이 보인다", () => {
    render(<PublicRevisionView {...base} requests={[{ status: "pending", submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "instagram" }]} />);
    expect(screen.getByRole("heading", { name: "요청 기록 1건" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "요청 기록" })).toHaveTextContent("인스타그램으로 주신 요청");
  });

  it("고객 링크 요청만 있으면 지금처럼 '남기신 요청 N건'", () => {
    render(<PublicRevisionView {...base} requests={[{ status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "사진을 밝게" }]} />);
    expect(screen.getByRole("heading", { name: "남기신 요청 1건" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "요청 기록" })).not.toBeInTheDocument();
  });

  it("완료 화면에서도 직접 적은 요청을 같은 모양으로 보여 준다", () => {
    render(<PublicRevisionCompleted title="로고" packageName="Standard" requests={[{ status: "done", sequence: 1, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "discord" }]} />);
    expect(screen.getByRole("list", { name: "요청 기록" })).toHaveTextContent("디스코드로 주신 요청");
    expect(screen.queryByTestId("revision-link-note")).not.toBeInTheDocument();
  });

  // 2026-11-18 코드 리뷰: 재발급하면 주소가 바뀌므로 '작업이 끝날 때까지 그대로'라고 약속하지 않는다.
  it("링크 안내를 켜면 요청 입력칸 바로 아래에 '새 링크를 받기 전까지 계속 쓰면 되고, 대화창 요청도 여기에 기록' 한 줄이 있다", () => {
    render(<PublicRevisionView {...base} showLinkNote />);
    const note = screen.getByTestId("revision-link-note");
    expect(note).toHaveTextContent("작업자가 새 링크를 보내기 전까지 이 링크를 계속 쓰시면 돼요. 평소 대화창으로 말씀하신 요청도 작업자가 여기에 함께 기록해요.");
    expect(note).not.toHaveTextContent("작업이 끝날 때까지 그대로");
    const form = screen.getByLabelText("수정 요청 내용").closest("form")!;
    expect(form.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.previousElementSibling).toBe(form);
  });

  // 이 브라우저 저장 모드의 링크는 고객에게 보낼 수 없어서, 넘기는 쪽이 켜지 않으면 그리지 않는다.
  it("링크 안내를 켜지 않으면 그 줄을 그리지 않는다", () => {
    render(<PublicRevisionView {...base} />);
    expect(screen.queryByTestId("revision-link-note")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("함께 기록해요");
  });

  // 직접 적은 요청의 시각은 고객이 보낸 때가 아니라 작업자가 적은 때다.
  it("직접 적은 요청의 날짜는 'O월 O일 기록', 고객 링크 요청은 지금처럼 'O월 O일 접수'", () => {
    render(<PublicRevisionView {...base} requests={[
      { status: "done", sequence: 1, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "kakao" },
      { status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "메인 문구를 바꿔 주세요" },
    ]} />);
    const [manual, link] = within(screen.getByRole("list", { name: "요청 기록" })).getAllByRole("listitem");
    expect(manual).toHaveTextContent("11월 18일 기록");
    expect(manual).not.toHaveTextContent("접수");
    expect(link).toHaveTextContent("11월 17일 접수");
    expect(link).not.toHaveTextContent("기록");
  });

  it("완료 화면에서도 직접 적은 요청은 '기록', 고객 링크 요청은 '접수'", () => {
    render(<PublicRevisionCompleted title="로고" packageName="Standard" requests={[
      { status: "done", sequence: 2, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "phone" },
      { status: "done", sequence: 1, submittedAt: "2026-11-17T03:00:00.000Z", body: "사진을 밝게" },
    ]} />);
    const [manual, link] = within(screen.getByRole("list", { name: "요청 기록" })).getAllByRole("listitem");
    expect(manual).toHaveTextContent("11월 18일 기록");
    expect(link).toHaveTextContent("11월 17일 접수");
  });
});

// 2026-11-17: 제작자가 확정한 추가 작업을 고객도 같은 화면에서 안다. 금액은 보여 주지 않는다(사용자 결정).
describe("고객 링크 화면: 확정된 추가 작업", () => {
  const base = { title: "브랜드 사이트", packageName: "Standard", revision, badgeLabel: "보안 링크", footnote: "안내", onSubmit: vi.fn() };

  it("확정된 추가 작업이 있으면 건수와 늘어난 기간을 보여 주고, 금액은 보여 주지 않는다", () => {
    render(<PublicRevisionView {...base} dueLabel="12월 15일 · 7일 남음" addons={{ count: 2, days: 5 }} />);
    const line = screen.getByTestId("revision-addons");
    expect(line).toHaveTextContent("추가 작업 2건이 확정됐어요.");
    // 마감은 작업자가 나중에 손으로 바꿀 수 있다. 그래서 지금 마감이 얼마나 늘었다고 말하지 않고, 있었던 일(추가 작업으로 더해진 기간)만 말한다.
    expect(line).toHaveTextContent("추가 작업으로 5일이 더해졌어요.");
    expect(line).not.toHaveTextContent("늘었어요");
    expect(document.body.textContent).not.toMatch(/₩|\d원/);
  });

  it("기간이 늘지 않은 추가 작업은 건수만 말한다", () => {
    render(<PublicRevisionView {...base} addons={{ count: 1, days: 0 }} />);
    const line = screen.getByTestId("revision-addons");
    expect(line).toHaveTextContent("추가 작업 1건이 확정됐어요.");
    expect(line).not.toHaveTextContent("더해졌어요");
  });

  it("확정된 추가 작업이 없거나 서버가 모르면(옛 서버) 그 줄을 그리지 않는다", () => {
    const first = render(<PublicRevisionView {...base} addons={{ count: 0, days: 0 }} />);
    expect(screen.queryByTestId("revision-addons")).not.toBeInTheDocument();
    first.unmount();
    render(<PublicRevisionView {...base} />);
    expect(screen.queryByTestId("revision-addons")).not.toBeInTheDocument();
  });
});

// 2026-12-07: 착수 전 질문 가운데 아직 답을 받지 않은 것을 고객 링크에서도 본다(1단계, 보여 주기만).
describe("고객 링크 화면: 알려 주실 것(착수 전 질문)", () => {
  const base = { title: "브랜드 사이트", packageName: "Standard", revision, badgeLabel: "보안 링크", footnote: "안내", onSubmit: vi.fn() };

  it("남은 질문을 받을 자료 바로 아래에 같은 모양의 '알려 주실 것' 번호 목록으로 보여 준다", () => {
    render(<PublicRevisionView {...base} intakePending={["참고 이미지"]} briefPending={["하고 싶은 일은?", "참고 예시는?"]} />);
    const intake = screen.getByTestId("revision-intake-pending");
    const brief = screen.getByTestId("revision-brief-pending");
    expect(intake.nextElementSibling).toBe(brief);
    expect(brief.className).toBe(intake.className);
    // 제목은 카톡 안내문의 "[알려 주실 것]"과 같은 말이고, 받을 자료처럼 제목 태그가 아닌 굵은 글자다.
    expect(brief.querySelector("strong")).toHaveTextContent(/^알려 주실 것$/);
    expect(within(brief).queryByRole("heading")).not.toBeInTheDocument();
    expect(within(intake).queryByRole("heading")).not.toBeInTheDocument();
    const list = within(brief).getByRole("list");
    expect(list.tagName).toBe("OL");
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["하고 싶은 일은?", "참고 예시는?"]);
    expect(brief).toHaveTextContent("평소 대화창으로 답해 주세요.");
  });

  it("받을 자료가 없어도 질문이 남았으면 요청 목록보다 위에 보여 준다", () => {
    render(<PublicRevisionView {...base} briefPending={["하고 싶은 일은?"]} requests={[{ status: "pending", body: "문구 수정" }]} />);
    expect(screen.queryByTestId("revision-intake-pending")).not.toBeInTheDocument();
    const brief = screen.getByTestId("revision-brief-pending");
    const requests = screen.getByRole("list", { name: "남기신 요청" });
    expect(brief.compareDocumentPosition(requests) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("남은 질문이 비었거나 서버가 모르면(옛 서버) 그리지 않는다", () => {
    const first = render(<PublicRevisionView {...base} intakePending={["참고 이미지"]} briefPending={[]} />);
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("알려 주실 것");
    first.unmount();
    render(<PublicRevisionView {...base} />);
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
  });

  it("번호 목록도 받을 자료 목록과 같은 CSS 규칙을 쓴다(새 색·새 부품 없음)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    expect(css).toMatch(/\.publicRevisionIntake :is\(ul, ol\) \{ margin: 2px 0 6px; padding-left: 18px;/);
    expect(css).not.toMatch(/publicRevisionBrief/);
  });
});

// 2026-12-08: 고객 링크에서 착수 전 질문에 바로 답하기(2단계).
describe("고객 링크 화면: 알려 주실 것에 바로 답하기", () => {
  const base = { title: "브랜드 사이트", packageName: "Standard", revision, badgeLabel: "보안 링크", footnote: "안내", onSubmit: vi.fn() };
  const questions = ["하고 싶은 일은?", "참고 예시는?"];

  it("질문마다 질문 글이 이름표로 붙은 여러 줄 입력 칸(500자)과 상자 아래 '답 보내기' 버튼 하나를 그리고, 빈 칸뿐이면 버튼을 막는다", () => {
    render(<PublicRevisionView {...base} intakePending={["참고 이미지"]} briefPending={questions} onAnswer={vi.fn()} />);
    const box = screen.getByTestId("revision-brief-pending");
    // 받을 자료 바로 아래, 같은 모양의 상자다.
    expect(screen.getByTestId("revision-intake-pending").nextElementSibling).toBe(box);
    expect(box.className).toBe(screen.getByTestId("revision-intake-pending").className);
    for (const question of questions) {
      const field = within(box).getByLabelText(question);
      expect(field.tagName).toBe("TEXTAREA");
      expect(field).toHaveAttribute("maxLength", "500");
    }
    expect(box).toHaveTextContent("여기에 바로 답하거나 평소 대화창으로 알려 주세요.");
    expect(box).not.toHaveTextContent("평소 대화창으로 답해 주세요.");
    const send = screen.getByRole("button", { name: "답 보내기" });
    expect(within(box).queryByRole("button")).not.toBeInTheDocument();
    expect(box.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(send).toBeDisabled();
    fireEvent.change(within(box).getByLabelText("참고 예시는?"), { target: { value: "   " } });
    expect(send).toBeDisabled();
  });

  it("빈 칸은 빼고 쓴 답만 앞뒤 공백을 빼서 보내고, 보내는 중·성공 상태를 알린다", async () => {
    let finish: (value: { status: "ok"; answered: number }) => void = () => {};
    const onAnswer = vi.fn(() => new Promise<{ status: "ok"; answered: number }>((resolve) => { finish = resolve; }));
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "  예약 받기  " } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    expect(onAnswer).toHaveBeenCalledWith([{ question: "하고 싶은 일은?", answer: "예약 받기" }]);
    expect(screen.getByRole("button", { name: "보내는 중…" })).toBeDisabled();
    // 결과를 읽어 줄 알림 자리는 보내기 전부터 있다(화면 읽기 프로그램이 바뀐 내용을 읽게).
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    finish({ status: "ok", answered: 1 });
    await waitFor(() => expect(status).toHaveTextContent("답을 보냈어요. 작업자가 확인해요."));
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("");
    expect(screen.getByRole("button", { name: "답 보내기" })).toBeDisabled();
  });

  it("답한 질문이 목록에서 빠지면 남은 질문만 보이고, 다 답하면 상자 대신 성공 문구 한 줄만 남는다", async () => {
    const onAnswer = vi.fn(async () => ({ status: "ok" as const, answered: 1 }));
    const view = render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("참고 예시는?"), { target: { value: "없음" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("답을 보냈어요."));

    view.rerender(<PublicRevisionView {...base} briefPending={["하고 싶은 일은?"]} onAnswer={onAnswer} />);
    expect(within(screen.getByTestId("revision-brief-pending")).getAllByRole("textbox")).toHaveLength(1);
    expect(screen.queryByLabelText("참고 예시는?")).not.toBeInTheDocument();

    view.rerender(<PublicRevisionView {...base} briefPending={[]} onAnswer={onAnswer} />);
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "답 보내기" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^답을 보냈어요\. 작업자가 확인해요\.$/);
  });

  it("보내지 못하면 다시 보내 달라는 안내를 알리고, 쓴 답은 그대로 둔다", async () => {
    const onAnswer = vi.fn().mockRejectedValueOnce(new Error("요청이 너무 빨라요. 잠시 뒤 다시 시도해주세요."));
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("요청이 너무 빨라요. 잠시 뒤 다시 시도해주세요.");
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("예약 받기");
    expect(screen.getByRole("button", { name: "답 보내기" })).toBeEnabled();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("보낸 질문을 하나도 못 찾았으면(이미 답 받음·질문 바뀜) 성공이라고 하지 않고 목록을 확인해 달라고 한다", async () => {
    const onAnswer = vi.fn(async () => ({ status: "ok" as const, answered: 0 }));
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("이미 답을 받았거나 바뀐 질문이에요.");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("예약 받기");
  });

  it("서버가 답 받기를 아직 지원하지 않으면 보내기를 거두고, 쓴 답은 읽기 전용으로 보여 주며 대화창으로 보내 달라고 한다", async () => {
    const onAnswer = vi.fn(async () => ({ status: "unsupported" as const }));
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "답 보내기" })).not.toBeInTheDocument());
    const box = screen.getByTestId("revision-brief-pending");
    // 쓴 답은 지우지 않고 복사할 수 있게 읽기 전용 칸으로 남긴다. 안 쓴 질문은 1단계처럼 글만.
    const written = within(box).getByLabelText("하고 싶은 일은?");
    expect(written).toHaveValue("예약 받기");
    expect(written).toHaveAttribute("readOnly");
    expect(within(box).queryByLabelText("참고 예시는?")).not.toBeInTheDocument();
    const items = within(box).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[1].textContent).toBe("참고 예시는?");
    expect(box).toHaveTextContent("이 링크로는 아직 답을 받을 수 없어요. 쓰신 답을 복사해 평소 대화창으로 보내 주세요.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("지원하지 않는 서버인데 쓴 답이 없으면 1단계처럼 목록과 대화창 안내만 보인다", async () => {
    const onAnswer = vi.fn(async () => ({ status: "unsupported" as const }));
    const view = render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "답 보내기" })).not.toBeInTheDocument());
    // 쓴 답을 받던 질문이 목록에서 사라지면(작업자가 '답 받음') 남은 질문은 글만 보인다.
    view.rerender(<PublicRevisionView {...base} briefPending={["참고 예시는?"]} onAnswer={onAnswer} />);
    const box = screen.getByTestId("revision-brief-pending");
    expect(within(box).queryByRole("textbox")).not.toBeInTheDocument();
    expect(box).toHaveTextContent("평소 대화창으로 답해 주세요. 답을 받으면 작업자가 이 목록에서 지워요.");
  });

  it("보낸 답 가운데 일부만 적혔으면 일부만 전달됐다고 사실대로 알리고, 쓴 칸은 비우지 않는다", async () => {
    const onAnswer = vi.fn(async () => ({ status: "ok" as const, answered: 1 }));
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.change(screen.getByLabelText("참고 예시는?"), { target: { value: "없음" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("보낸 답 2개 중 1개만 전달됐어요.");
    expect(screen.getByRole("status")).not.toHaveTextContent("답을 보냈어요.");
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("예약 받기");
    expect(screen.getByLabelText("참고 예시는?")).toHaveValue("없음");
  });

  it("답 입력 칸 아래에 민감한 정보는 적지 말라는 한 줄을 둔다", () => {
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={vi.fn()} />);
    expect(screen.getByTestId("revision-brief-pending")).toHaveTextContent("주민번호·계좌번호 같은 민감한 정보는 적지 마세요.");
  });

  // 리뷰 MEDIUM 2: 답을 쓰다가 수정 요청을 보내 접수 화면으로 바뀌어도, 돌아오면 쓰던 답과 보내는 중 상태가 남는다.
  it("답을 쓰다 수정 요청을 보내고 '다른 요청 남기기'로 돌아와도 쓰던 답이 남는다", async () => {
    const onSubmit = vi.fn(async () => "pending" as const);
    render(<PublicRevisionView {...base} onSubmit={onSubmit} briefPending={questions} onAnswer={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "쓰던 답" } });
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "로고를 키워 주세요" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await screen.findByRole("heading", { name: "수정 요청을 남겼어요" });
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다른 요청 남기기" }));
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("쓰던 답");
    expect(screen.getByRole("button", { name: "답 보내기" })).toBeEnabled();
  });

  it("답을 보내는 중에 수정 요청 접수 화면으로 바뀌어도, 돌아오면 보낸 결과 알림이 남아 있다", async () => {
    let finish: (value: { status: "ok"; answered: number }) => void = () => {};
    const onAnswer = vi.fn(() => new Promise<{ status: "ok"; answered: number }>((resolve) => { finish = resolve; }));
    const onSubmit = vi.fn(async () => "pending" as const);
    render(<PublicRevisionView {...base} onSubmit={onSubmit} briefPending={questions} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약 받기" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));
    expect(screen.getByRole("button", { name: "보내는 중…" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("수정 요청 내용"), { target: { value: "로고를 키워 주세요" } });
    fireEvent.click(screen.getByRole("button", { name: /요청 남기기/ }));
    await screen.findByRole("heading", { name: "수정 요청을 남겼어요" });
    finish({ status: "ok", answered: 1 });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "다른 요청 남기기" }));
    await waitFor(() => expect(screen.getByTestId("revision-brief-status")).toHaveTextContent("답을 보냈어요. 작업자가 확인해요."));
  });

  it("앞 질문이 목록에서 빠져도 남은 질문의 입력 칸은 같은 칸이다(질문 글로 구분)", () => {
    const view = render(<PublicRevisionView {...base} briefPending={questions} onAnswer={vi.fn()} />);
    const second = screen.getByLabelText("참고 예시는?");
    view.rerender(<PublicRevisionView {...base} briefPending={["참고 예시는?"]} onAnswer={vi.fn()} />);
    expect(screen.getByLabelText("참고 예시는?")).toBe(second);
  });

  it("답 받기를 넘기지 않은 화면(옛 방식)은 입력 칸 없이 목록과 대화창 안내만 그린다", () => {
    render(<PublicRevisionView {...base} briefPending={questions} />);
    expect(screen.queryByRole("textbox", { name: "하고 싶은 일은?" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "답 보내기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("새 색·새 부품 없이 수정 요청 폼의 클래스를 다시 쓴다", () => {
    render(<PublicRevisionView {...base} briefPending={questions} onAnswer={vi.fn()} />);
    const send = screen.getByRole("button", { name: "답 보내기" });
    expect(send.className).toBe(screen.getByRole("button", { name: /요청 남기기/ }).className);
    expect(screen.getByLabelText("하고 싶은 일은?").closest(".publicRevisionFields")).not.toBeNull();
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    expect(css).not.toMatch(/publicRevisionBrief|briefAnswer/);
  });
});
