import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createSeedState } from "@/lib/store";
import { PublicRevisionForm } from "./public-revision-form";
import { useWorkspace } from "./workspace-provider";

vi.mock("./workspace-provider", async () => {
  const actual = await vi.importActual<typeof import("./workspace-provider")>("./workspace-provider");
  return { ...actual, useWorkspace: vi.fn() };
});

vi.mock("@/lib/supabase", async () => {
  const actual = await vi.importActual<typeof import("@/lib/supabase")>("@/lib/supabase");
  return {
    ...actual,
    getHostedRuntimeBoundary: () => ({ requestedMode: "local", configured: false }),
    getSupabaseBrowserClient: () => null,
  };
});

const seed = createSeedState("2026-08-16");

function mountWith(jobs: typeof seed.jobs, token: string) {
  vi.mocked(useWorkspace).mockReturnValue({
    jobs,
    settings: {},
    hydrated: true,
    recordPublicRevision: vi.fn(),
  } as unknown as ReturnType<typeof useWorkspace>);
  return render(<PublicRevisionForm token={token} />);
}

describe("PublicRevisionForm 로컬 모드 안내", () => {
  it("이 브라우저에 없는 링크는 '꺼졌다'가 아니라 기기 문제라고 말한다", () => {
    mountWith([], "token_from_another_device");

    // 고객에게 "링크가 꺼졌다"고 하면 작업자에게 헛된 확인 요청이 간다.
    expect(screen.getByText(/작업자 기기에 저장된 일감을 여는 주소/)).toBeInTheDocument();
    expect(screen.queryByText(/링크가 꺼졌거나/)).not.toBeInTheDocument();
  });

  it("링크를 실제로 끈 경우에는 꺼졌다고 말한다", () => {
    const job = { ...seed.jobs[0], revisionPortalToken: "token_off", revisionPortalEnabled: false };
    mountWith([job], "token_off");

    expect(screen.getByText(/링크가 꺼졌거나/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "작업이 완료됐어요" })).not.toBeInTheDocument();
  });

  // 1번: 링크를 켠 채로 일감을 완료하면 고객은 완료 화면을 본다.
  it("링크를 켠 채 완료한 일감은 완료 날짜와 함께 완료 화면을 보여 준다", () => {
    const job = { ...seed.jobs[0], revisionPortalToken: "token_done", revisionPortalEnabled: true, status: "completed" as const, completedAt: "2026-11-03T05:00:00.000Z" };
    mountWith([job], "token_done");

    expect(screen.getByRole("heading", { name: "작업이 완료됐어요" })).toBeInTheDocument();
    expect(screen.getByTestId("completed-date")).toHaveTextContent("11월 3일 완료");
    expect(screen.queryByLabelText("수정 요청 내용")).not.toBeInTheDocument();
  });

  it("링크를 끈 뒤 완료한 일감은 지금처럼 사용할 수 없는 링크다", () => {
    const job = { ...seed.jobs[0], revisionPortalToken: "token_off_done", revisionPortalEnabled: false, status: "completed" as const, completedAt: "2026-11-03T05:00:00.000Z" };
    mountWith([job], "token_off_done");

    expect(screen.getByRole("heading", { name: "사용할 수 없는 링크예요" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "작업이 완료됐어요" })).not.toBeInTheDocument();
  });

  it("보관한 일감은 완료 화면을 보이지 않는다", () => {
    const job = { ...seed.jobs[0], revisionPortalToken: "token_archived", revisionPortalEnabled: true, status: "archived" as const };
    mountWith([job], "token_archived");

    expect(screen.getByRole("heading", { name: "사용할 수 없는 링크예요" })).toBeInTheDocument();
  });

  it("진행 중인 일감에는 요청 목록을 상태와 함께 보여 주고, 작업자가 직접 적은 요청은 원문 없이 받은 경로만 보인다", () => {
    const job = {
      ...seed.jobs[0],
      revisionPortalToken: "token_list",
      revisionPortalEnabled: true,
      status: "active" as const,
      revisions: [
        { id: "r1", jobId: seed.jobs[0].id, source: "public" as const, body: "메인 사진 교체", status: "new" as const, usage: "pending" as const, sequence: null, submittedAt: "2026-11-03T05:00:00.000Z" },
        { id: "m1", jobId: seed.jobs[0].id, source: "manual" as const, channel: "kakao" as const, body: "작업자 메모", status: "new" as const, usage: "pending" as const, sequence: null, submittedAt: "2026-11-03T06:00:00.000Z" },
      ],
    };
    mountWith([job], "token_list");

    const list = screen.getByRole("list", { name: "요청 기록" });
    expect(list).toHaveTextContent("메인 사진 교체");
    expect(list).toHaveTextContent("카카오톡으로 주신 요청");
    expect(list).not.toHaveTextContent("작업자 메모");
  });

  // 2026-11-18 코드 리뷰: 잘못 적어 되돌린 직접 기록이 고객에게 '반려'로 보이면 안 된다.
  it("되돌린 직접 기록은 목록에 없고, 남은 것이 고객 링크 요청뿐이면 제목은 '남기신 요청 N건'", () => {
    const job = {
      ...seed.jobs[0],
      revisionPortalToken: "token_reverted",
      revisionPortalEnabled: true,
      status: "active" as const,
      revisions: [
        { id: "r1", jobId: seed.jobs[0].id, source: "public" as const, body: "메인 사진 교체", status: "new" as const, usage: "pending" as const, sequence: null, submittedAt: "2026-11-03T05:00:00.000Z" },
        { id: "m1", jobId: seed.jobs[0].id, source: "manual" as const, channel: "kakao" as const, body: "잘못 적은 메모", status: "void" as const, usage: "pending" as const, sequence: null, submittedAt: "2026-11-03T06:00:00.000Z", revertedAt: "2026-11-03T06:05:00.000Z", revertReason: "잘못 적음" },
      ],
    };
    mountWith([job], "token_reverted");

    expect(screen.getByRole("heading", { name: "남기신 요청 1건" })).toBeInTheDocument();
    const items = within(screen.getByRole("list", { name: "남기신 요청" })).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("메인 사진 교체");
    expect(screen.queryByRole("list", { name: "요청 기록" })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/카카오톡으로 주신 요청|반려|잘못 적/);
  });

  // 이 브라우저 저장 모드의 링크는 작업자 브라우저에서만 열려 고객에게 보낼 수 없다.
  it("이 브라우저 저장 모드에서는 '이 링크를 계속 쓰시면 돼요' 안내를 그리지 않는다", () => {
    const job = { ...seed.jobs[0], revisionPortalToken: "token_local", revisionPortalEnabled: true, status: "active" as const };
    mountWith([job], "token_local");

    expect(screen.getByLabelText("수정 요청 내용")).toBeInTheDocument();
    expect(screen.queryByTestId("revision-link-note")).not.toBeInTheDocument();
  });

  // 2026-12-07: 로컬 모드도 서버와 같은 규칙(답 안 받은 것만·순서·5개·80자)으로 남은 착수 전 질문을 보인다.
  it("진행 중인 일감에는 답 안 받은 착수 전 질문만 '알려 주실 것'으로 보이고, 작업자 메모는 화면 어디에도 없다", () => {
    const job = {
      ...seed.jobs[0],
      revisionPortalToken: "token_brief",
      revisionPortalEnabled: true,
      status: "active" as const,
      briefQuestions: [
        { id: "b1", question: "하고 싶은 일은?", note: "작업자만 보는 메모" },
        { id: "b2", question: "참고 예시는?", answeredAt: "2026-11-02T02:00:00.000Z", note: "답 받은 메모" },
        { id: "b3", question: "꼭 넣을 것은?" },
      ],
    };
    mountWith([job], "token_brief");

    const brief = screen.getByTestId("revision-brief-pending");
    expect(within(brief).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["하고 싶은 일은?", "꼭 넣을 것은?"]);
    expect(document.body).not.toHaveTextContent(/작업자만 보는 메모|답 받은 메모|참고 예시는\?/);
  });

  it("질문을 모두 답 받았거나 질문이 없는 옛 일감이면 '알려 주실 것'을 그리지 않는다", () => {
    const answered = {
      ...seed.jobs[0],
      revisionPortalToken: "token_answered",
      revisionPortalEnabled: true,
      status: "active" as const,
      briefQuestions: [{ id: "b1", question: "하고 싶은 일은?", answeredAt: "2026-11-02T02:00:00.000Z" }],
    };
    const first = mountWith([answered], "token_answered");
    expect(screen.getByLabelText("수정 요청 내용")).toBeInTheDocument();
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
    first.unmount();

    const legacy = { ...seed.jobs[0], revisionPortalToken: "token_legacy", revisionPortalEnabled: true, status: "active" as const };
    delete legacy.briefQuestions;
    mountWith([legacy], "token_legacy");
    expect(screen.getByLabelText("수정 요청 내용")).toBeInTheDocument();
    expect(screen.queryByTestId("revision-brief-pending")).not.toBeInTheDocument();
  });

  // 2026-12-08: 로컬 모드도 고객 링크에서 바로 답한다. 같은 브라우저 저장소의 일감에 서버와 같은 규칙으로 적는다.
  it("답을 보내면 이 브라우저의 일감에 적는 함수로 질문 글과 답을 넘기고 성공을 알린다", async () => {
    const job = {
      ...seed.jobs[0],
      revisionPortalToken: "token_answer",
      revisionPortalEnabled: true,
      status: "active" as const,
      briefQuestions: [{ id: "b1", question: "하고 싶은 일은?" }, { id: "b2", question: "참고 예시는?" }],
    };
    const answerPublicBriefQuestions = vi.fn(() => 1);
    vi.mocked(useWorkspace).mockReturnValue({
      jobs: [job],
      settings: {},
      hydrated: true,
      recordPublicRevision: vi.fn(),
      answerPublicBriefQuestions,
    } as unknown as ReturnType<typeof useWorkspace>);
    render(<PublicRevisionForm token="token_answer" />);

    fireEvent.change(screen.getByLabelText("참고 예시는?"), { target: { value: "없음" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("답을 보냈어요. 작업자가 확인해요."));
    expect(answerPublicBriefQuestions).toHaveBeenCalledWith("token_answer", [{ question: "참고 예시는?", answer: "없음" }]);
  });

  it("그 사이 링크가 꺼져 적을 일감이 없으면 실패로 알리고 쓴 답을 남긴다", async () => {
    const job = {
      ...seed.jobs[0],
      revisionPortalToken: "token_gone",
      revisionPortalEnabled: true,
      status: "active" as const,
      briefQuestions: [{ id: "b1", question: "하고 싶은 일은?" }],
    };
    vi.mocked(useWorkspace).mockReturnValue({
      jobs: [job],
      settings: {},
      hydrated: true,
      recordPublicRevision: vi.fn(),
      answerPublicBriefQuestions: vi.fn(() => null),
    } as unknown as ReturnType<typeof useWorkspace>);
    render(<PublicRevisionForm token="token_gone" />);

    fireEvent.change(screen.getByLabelText("하고 싶은 일은?"), { target: { value: "예약" } });
    fireEvent.click(screen.getByRole("button", { name: "답 보내기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("사용할 수 없는 링크예요.");
    expect(screen.getByLabelText("하고 싶은 일은?")).toHaveValue("예약");
  });
});
