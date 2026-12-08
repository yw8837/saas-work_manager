import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { answerBriefQuestions, clearBriefCustomerAnswer, completeRevision, getRevisionSummary, recordRevision, setBriefQuestionNote, toggleBriefQuestion } from "@/lib/domain";
import { createSeedState } from "@/lib/store";
import { describe, expect, it } from "vitest";
import {
  clearHostedDraft,
  hostedDraftKey,
  isPublicRevisionAppendOnly,
  mergeConcurrentWorkspaceState,
  preserveQueuedRevisionEvidence,
  readHostedDraft,
  resolveHostedSaveConflict,
  writeHostedDraft,
} from "./workspace-provider";

function clone<T>(value: T): T {
  return structuredClone(value);
}

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

describe("hosted workspace serialization", () => {
  it("preserves public evidence through two queued owner edits without collapsing their order", () => {
    const base = createSeedState("2026-08-15");
    const firstOwnerEdit = clone(base);
    firstOwnerEdit.jobs[0].tasks[0].status = "done";

    const secondOwnerEdit = clone(firstOwnerEdit);
    secondOwnerEdit.jobs[0].tasks[1].status = "done";

    const remoteWithPublicEvidence = clone(base);
    remoteWithPublicEvidence.jobs[0].revisions.push({
      id: "revision_remote_between_owner_edits",
      jobId: remoteWithPublicEvidence.jobs[0].id,
      source: "public",
      body: "두 저장 사이에 들어온 고객 요청",
      status: "new",
      usage: "used",
      sequence: 2,
      submittedAt: "2026-08-15T03:00:00.000Z",
    });

    const latestVisible = preserveQueuedRevisionEvidence(
      secondOwnerEdit,
      secondOwnerEdit,
      remoteWithPublicEvidence,
    );
    const firstActualSave = preserveQueuedRevisionEvidence(
      firstOwnerEdit,
      latestVisible,
      remoteWithPublicEvidence,
    );
    const secondActualSave = preserveQueuedRevisionEvidence(
      secondOwnerEdit,
      latestVisible,
      firstActualSave,
    );

    expect(firstActualSave.jobs[0].tasks[0].status).toBe("done");
    expect(firstActualSave.jobs[0].tasks[1].status).not.toBe("done");
    expect(secondActualSave.jobs[0].tasks.slice(0, 2).map((task) => task.status)).toEqual(["done", "done"]);
    expect(secondActualSave.jobs[0].revisions.some((item) => item.id === "revision_remote_between_owner_edits")).toBe(true);
  });

  it("three-way merges disjoint cross-device edits and reports a true same-field conflict", () => {
    const base = createSeedState("2026-08-15");
    const local = clone(base);
    const remote = clone(base);
    local.jobs[0].tasks[0].status = "done";
    local.jobs[0].updatedAt = "2026-08-15T01:00:00.000Z";
    remote.jobs[0].tasks[1].status = "done";
    remote.jobs[0].updatedAt = "2026-08-15T02:00:00.000Z";

    const merged = mergeConcurrentWorkspaceState(base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.state.jobs[0].tasks.slice(0, 2).map((task) => task.status)).toEqual(["done", "done"]);
    expect(merged.state.jobs[0].updatedAt).toBe("2026-08-15T02:00:00.000Z");

    const conflictingRemote = clone(base);
    local.jobs[0].clientLabel = "로컬 편집";
    conflictingRemote.jobs[0].clientLabel = "다른 기기 편집";
    const conflict = mergeConcurrentWorkspaceState(base, local, conflictingRemote);
    expect(conflict.conflicts).toContain("workspace.jobs[job_seed_mora].clientLabel");
    expect(conflict.state.jobs[0].clientLabel).toBe("로컬 편집");
  });

  it("다른 기기에서 바꾼 받은 곳이 병합 뒤 남는다", () => {
    const base = createSeedState("2026-08-15");
    const local = clone(base);
    const remote = clone(base);
    expect("source" in base.jobs[0]).toBe(false);
    // 이 기기는 다른 칸을 고쳤고, 다른 기기는 받은 곳만 정했다.
    local.jobs[0].tasks[0].status = "done";
    local.jobs[0].updatedAt = "2026-08-15T01:00:00.000Z";
    remote.jobs[0] = { ...remote.jobs[0], source: "referral", updatedAt: "2026-08-15T02:00:00.000Z" };

    const merged = mergeConcurrentWorkspaceState(base, local, remote);

    expect(merged.conflicts).toEqual([]);
    expect(merged.state.jobs[0].source).toBe("referral");
    expect(merged.state.jobs[0].tasks[0].status).toBe("done");
  });

  it("한 기기에서 남긴 시작 안내 보낸 시각이 병합 뒤 남는다(어느 쪽에서 남겨도)", () => {
    const base = createSeedState("2026-08-15");
    const local = clone(base);
    const remote = clone(base);
    expect("startSharedAt" in base.jobs[0]).toBe(false);
    // 이 기기는 다른 칸을 고쳤고, 다른 기기는 시작 안내를 복사해 보낸 시각만 남겼다.
    local.jobs[0].tasks[0].status = "done";
    local.jobs[0].updatedAt = "2026-08-15T01:00:00.000Z";
    remote.jobs[0] = { ...remote.jobs[0], startSharedAt: "2026-08-15T02:00:00.000Z", updatedAt: "2026-08-15T02:00:00.000Z" };

    for (const merged of [mergeConcurrentWorkspaceState(base, local, remote), mergeConcurrentWorkspaceState(base, remote, local)]) {
      expect(merged.conflicts).toEqual([]);
      expect(merged.state.jobs[0].startSharedAt).toBe("2026-08-15T02:00:00.000Z");
      expect(merged.state.jobs[0].tasks[0].status).toBe("done");
    }
  });

  it("두 기기가 시작 안내 보낸 시각·완료 시각을 각각 남겨도 충돌 없이 먼저 것을 남긴다", () => {
    const base = createSeedState("2026-08-15");
    const local = clone(base);
    const remote = clone(base);
    local.jobs[0] = { ...local.jobs[0], startSharedAt: "2026-08-15T03:00:00.000Z", completedAt: "2026-08-15T05:00:00.000Z", updatedAt: "2026-08-15T05:00:00.000Z" };
    remote.jobs[0] = { ...remote.jobs[0], startSharedAt: "2026-08-15T02:00:00.000Z", completedAt: "2026-08-15T06:00:00.000Z", updatedAt: "2026-08-15T06:00:00.000Z" };

    for (const merged of [mergeConcurrentWorkspaceState(base, local, remote), mergeConcurrentWorkspaceState(base, remote, local)]) {
      expect(merged.conflicts).toEqual([]);
      expect(merged.state.jobs[0].startSharedAt).toBe("2026-08-15T02:00:00.000Z");
      expect(merged.state.jobs[0].completedAt).toBe("2026-08-15T05:00:00.000Z");
    }
  });

  it("할 일의 완료 시각은 일감 규칙을 따르지 않고 지금처럼 충돌로 남긴다", () => {
    const base = createSeedState("2026-08-15");
    const local = clone(base);
    const remote = clone(base);
    local.jobs[0].tasks[0] = { ...local.jobs[0].tasks[0], completedAt: "2026-08-15T03:00:00.000Z" };
    remote.jobs[0].tasks[0] = { ...remote.jobs[0].tasks[0], completedAt: "2026-08-15T02:00:00.000Z" };

    expect(mergeConcurrentWorkspaceState(base, local, remote).conflicts).toEqual([
      `workspace.jobs[${base.jobs[0].id}].tasks[${base.jobs[0].tasks[0].id}].completedAt`,
    ]);
  });

  it("두 기기가 각각 일감을 만들면 누적 카운터를 합산해 무료 한도를 우회할 수 없게 한다", () => {
    const base = createSeedState("2026-08-15");
    base.jobsCreatedTotal = 3;
    const local = clone(base);
    const remote = clone(base);

    // 두 기기가 같은 시점에서 각각 한 건씩 만들면 둘 다 4가 된다.
    local.jobs = [{ ...clone(base.jobs[0]), id: "job_local_new" }, ...local.jobs];
    local.jobsCreatedTotal = 4;
    remote.jobs = [{ ...clone(base.jobs[0]), id: "job_remote_new" }, ...remote.jobs];
    remote.jobsCreatedTotal = 4;

    const merged = mergeConcurrentWorkspaceState(base, local, remote);

    // 일감은 합집합으로 늘어나므로 카운터도 그만큼 늘어야 한다.
    expect(merged.state.jobs).toHaveLength(base.jobs.length + 2);
    expect(merged.state.jobsCreatedTotal).toBe(5);
    expect(merged.conflicts).toEqual([]);
  });

  // 수정 완료는 작업자 문서 저장으로 처리한다. 그 사이 고객이 링크로 새 요청을 남겨도(서버가 기록을 추가) 둘 다 살아야 한다.
  it("작업자의 '수정 완료'와 그 사이 고객이 남긴 새 요청을 충돌 없이 둘 다 살린다", () => {
    const base = createSeedState("2026-08-15");
    const jobId = base.jobs[0].id;
    base.jobs[0] = recordRevision(base.jobs[0], { revisionId: "r_first", source: "public", body: "첫 요청", submittedAt: "2026-08-16T00:00:00.000Z" }).job;
    const local = clone(base);
    const remote = clone(base);

    local.jobs[0] = completeRevision(local.jobs[0], "r_first", "2026-08-16T02:00:00.000Z");
    remote.jobs[0] = recordRevision(remote.jobs[0], { revisionId: "r_second", source: "public", body: "두 번째 요청", submittedAt: "2026-08-16T01:00:00.000Z" }).job;

    const merged = mergeConcurrentWorkspaceState(base, local, remote);
    const job = merged.state.jobs.find((item) => item.id === jobId)!;

    expect(merged.conflicts).toEqual([]);
    const ours = job.revisions.filter((item) => item.id.startsWith("r_"));
    expect(ours.map((item) => [item.id, item.usage])).toEqual([["r_first", "used"], ["r_second", "pending"]]);
    // 기본 예시에 이미 1회 쓴 기록이 있어서 사용 2회, 대기 1건이 된다.
    expect(getRevisionSummary(job)).toMatchObject({ used: 2, pending: 1 });
  });

  // Codex 4차 P1: 다른 기기의 '수정 완료'를 '고객 요청이 붙은 것뿐'으로 잘못 보면 오래된 확인 대기로 덮어쓴다.
  it("저장 충돌 때 '고객 요청 추가만'은 새 기록만 붙은 경우로 좁히고, 기존 기록이 바뀌면 아니다", () => {
    const previous = createSeedState("2026-08-15");
    previous.jobs[0] = recordRevision(previous.jobs[0], { revisionId: "r_a", source: "public", body: "요청 A", submittedAt: "2026-08-16T00:00:00.000Z" }).job;

    const appended = clone(previous);
    appended.jobs[0] = recordRevision(appended.jobs[0], { revisionId: "r_new", source: "public", body: "새 요청", submittedAt: "2026-08-16T01:00:00.000Z" }).job;
    expect(isPublicRevisionAppendOnly(previous, appended)).toBe(true);

    const completedElsewhere = clone(previous);
    completedElsewhere.jobs[0] = completeRevision(completedElsewhere.jobs[0], "r_a", "2026-08-16T02:00:00.000Z");
    expect(isPublicRevisionAppendOnly(previous, completedElsewhere)).toBe(false);
  });

  it("다른 기기가 '수정 완료'한 요청을 이 기기의 오래된 저장(다른 항목 편집)이 확인 대기로 되돌리지 않는다", () => {
    const previous = createSeedState("2026-08-15");
    previous.jobs[0] = recordRevision(previous.jobs[0], { revisionId: "r_a", source: "public", body: "요청 A", submittedAt: "2026-08-16T00:00:00.000Z" }).job;
    const local = clone(previous);
    local.jobs[0] = { ...local.jobs[0], title: "이 기기에서 바꾼 제목" };
    const remote = clone(previous);
    remote.jobs[0] = completeRevision(remote.jobs[0], "r_a", "2026-08-16T02:00:00.000Z");

    expect(isPublicRevisionAppendOnly(previous, remote)).toBe(false);
    const merged = mergeConcurrentWorkspaceState(previous, local, remote);
    const job = merged.state.jobs[0];
    expect(merged.conflicts).toEqual([]);
    expect(job.title).toBe("이 기기에서 바꾼 제목");
    expect(job.revisions.find((item) => item.id === "r_a")).toMatchObject({ usage: "used", status: "done" });
  });

  // Codex 4차 P2: 두 기기가 서로 다른 요청을 각각 완료하면 필드 합치기는 둘 다 받아들여 한도를 넘기거나 회차가 겹친다.
  it.each([
    ["포함 한도를 넘기는 경우", 2],
    ["한도 안이지만 회차 번호가 겹치는 경우", 3],
  ])("두 기기의 '수정 완료'를 합친 결과가 규칙을 깨면(%s) 충돌로 멈춘다", (_, limit) => {
    const previous = createSeedState("2026-08-15");
    let job = { ...previous.jobs[0], revisionLimit: limit };
    for (const id of ["r_a", "r_b"]) job = recordRevision(job, { revisionId: id, source: "public", body: id, submittedAt: "2026-08-16T00:00:00.000Z" }).job;
    previous.jobs[0] = job;
    const local = clone(previous);
    local.jobs[0] = completeRevision(local.jobs[0], "r_a", "2026-08-16T02:00:00.000Z");
    const remote = clone(previous);
    remote.jobs[0] = completeRevision(remote.jobs[0], "r_b", "2026-08-16T02:00:00.000Z");

    const merged = mergeConcurrentWorkspaceState(previous, local, remote);
    expect(merged.conflicts).toContain(`workspace.jobs[${job.id}].revisions`);
  });

  it("원래부터 한도를 넘은 기록이 있어도, 합치기가 새로 깬 게 아니면 저장을 막지 않는다", () => {
    const previous = createSeedState("2026-08-15");
    // 예시 일감은 이미 1회를 썼다. 한도를 0으로 낮춰 원래부터 깨진 상태를 만든다.
    previous.jobs[0] = { ...previous.jobs[0], revisionLimit: 0 };
    const local = clone(previous);
    local.jobs[0] = { ...local.jobs[0], title: "제목만 바꿈" };
    const remote = clone(previous);
    remote.jobs[0] = recordRevision(remote.jobs[0], { revisionId: "r_new", source: "public", body: "새 요청", submittedAt: "2026-08-16T01:00:00.000Z" }).job;

    expect(mergeConcurrentWorkspaceState(previous, local, remote).conflicts).toEqual([]);
  });

  // Codex 5차 P2: 원래 회차가 겹친 일감이라고 검사를 통째로 건너뛰면, 두 기기의 동시 완료로 새로 늘어난 초과·중복을 놓친다.
  it("원래 회차가 겹친 일감에서도 합치기가 초과·중복을 더 늘리면 충돌로 멈춘다", () => {
    const previous = createSeedState("2026-08-15");
    // 예시 일감은 이미 1회차를 썼다. 같은 1회차 기록을 하나 더 넣어 원래부터 회차가 겹친 상태(사용 2·한도 3)를 만든다.
    let job = {
      ...previous.jobs[0],
      revisionLimit: 3,
      revisions: [
        ...previous.jobs[0].revisions,
        { id: "r_dup", jobId: previous.jobs[0].id, source: "manual" as const, body: "겹친 회차", status: "done" as const, usage: "used" as const, sequence: 1, submittedAt: "2026-08-15T05:00:00.000Z" },
      ],
    };
    for (const id of ["r_x", "r_y"]) job = recordRevision(job, { revisionId: id, source: "public", body: id, submittedAt: "2026-08-16T00:00:00.000Z" }).job;
    previous.jobs[0] = job;
    const local = clone(previous);
    local.jobs[0] = completeRevision(local.jobs[0], "r_x", "2026-08-16T02:00:00.000Z");
    const remote = clone(previous);
    remote.jobs[0] = completeRevision(remote.jobs[0], "r_y", "2026-08-16T02:00:00.000Z");

    const merged = mergeConcurrentWorkspaceState(previous, local, remote);
    expect(getRevisionSummary(merged.state.jobs[0]).used).toBe(4);
    expect(merged.conflicts).toContain(`workspace.jobs[${job.id}].revisions`);
  });

  // Codex 5차 P2: 다른 기기가 '수정 완료로 기록'한 새 수동 기록도 새 id라서 '고객 요청 추가만' 경로로 들어온다.
  it("'추가만'으로 보이는 충돌에서도 합친 결과가 한도를 넘거나 회차가 겹치면 충돌로 돌려준다", () => {
    const previous = createSeedState("2026-08-15");
    previous.jobs[0] = recordRevision({ ...previous.jobs[0], revisionLimit: 2 }, { revisionId: "r_a", source: "public", body: "요청 A", submittedAt: "2026-08-16T00:00:00.000Z" }).job;
    const local = clone(previous);
    local.jobs[0] = completeRevision(local.jobs[0], "r_a", "2026-08-16T02:00:00.000Z");
    const remote = clone(previous);
    remote.jobs[0] = recordRevision(remote.jobs[0], { revisionId: "r_manual", source: "manual", channel: "kakao", body: "다른 기기 수동 완료", submittedAt: "2026-08-16T01:00:00.000Z", completed: true }).job;

    expect(isPublicRevisionAppendOnly(previous, remote)).toBe(true);
    const resolved = resolveHostedSaveConflict(previous, local, remote);
    expect(resolved.conflicts).toContain(`workspace.jobs[${previous.jobs[0].id}].revisions`);

    // 고객 요청(확인 대기)만 붙은 경우는 그대로 붙이고 충돌이 아니다.
    const publicOnly = clone(previous);
    publicOnly.jobs[0] = recordRevision(publicOnly.jobs[0], { revisionId: "r_public", source: "public", body: "새 고객 요청", submittedAt: "2026-08-16T01:00:00.000Z" }).job;
    const appended = resolveHostedSaveConflict(previous, local, publicOnly);
    expect(appended.conflicts).toEqual([]);
    expect(appended.state.jobs[0].revisions.map((item) => [item.id, item.usage]).slice(-2)).toEqual([["r_a", "used"], ["r_public", "pending"]]);
  });

  // Codex 7차 P2: 충돌로 멈출 때 화면 보존 과정에서 다른 기기의 새 완료 기록이 이 기기 화면에 붙으면,
  // 이 기기 화면이 한도를 넘은 상태가 된다. 그 위반을 '원래 있던 위반'으로 인정하면 다음 합치기가 그대로 저장한다.
  it("이 기기 화면에만 있는 한도 초과(합치는 중에 붙은 것)는 원래 있던 위반으로 인정하지 않는다", () => {
    const base = createSeedState("2026-08-15");
    // 예시 일감은 이미 1회를 썼다. 한도 2.
    base.jobs[0] = { ...base.jobs[0], revisionLimit: 2 };
    const remote = clone(base);
    remote.jobs[0] = recordRevision(remote.jobs[0], { revisionId: "r_other_manual", source: "manual", channel: "kakao", body: "다른 기기 수동 완료", submittedAt: "2026-08-16T01:00:00.000Z", completed: true }).job;
    const local = clone(base);
    local.jobs[0] = recordRevision(local.jobs[0], { revisionId: "r_local_manual", source: "manual", channel: "kakao", body: "이 기기 수동 완료", submittedAt: "2026-08-16T01:30:00.000Z", completed: true }).job;
    // 자동 저장을 멈출 때 화면 보존이 서버의 새 기록을 붙인 상태.
    const preservedLocal = preserveQueuedRevisionEvidence(local, local, remote);
    expect(getRevisionSummary(preservedLocal.jobs[0]).used).toBe(3);

    expect(mergeConcurrentWorkspaceState(base, preservedLocal, remote).conflicts).toContain(`workspace.jobs[${base.jobs[0].id}].revisions`);
  });

  it("한쪽만 일감을 만든 병합에서도 누적 카운터가 뒤로 가지 않는다", () => {
    const base = createSeedState("2026-08-15");
    base.jobsCreatedTotal = 6;
    const local = clone(base);
    const remote = clone(base);
    remote.jobs = [{ ...clone(base.jobs[0]), id: "job_remote_only" }, ...remote.jobs];
    remote.jobsCreatedTotal = 7;

    const merged = mergeConcurrentWorkspaceState(base, local, remote);
    expect(merged.state.jobsCreatedTotal).toBe(7);
  });

  it("keeps a failed hosted draft with its base version and base state until explicitly cleared", () => {
    const storage = new MemoryStorage();
    const base = createSeedState("2026-08-15");
    const dirty = clone(base);
    dirty.jobs[0].clientLabel = "저장 실패 뒤에도 남아야 함";

    writeHostedDraft("owner-a", dirty, 17, base, "network unavailable", storage);

    expect(JSON.parse(storage.getItem("ilgamcheck:mvp:v2:user:owner-a") ?? "null").jobs[0].clientLabel)
      .toBe("저장 실패 뒤에도 남아야 함");
    const draft = readHostedDraft("owner-a", storage);
    expect(draft).toMatchObject({ baseVersion: 17, failure: "network unavailable" });
    expect(draft?.baseState.jobs.map((job) => job.id)).toEqual(base.jobs.map((job) => job.id));

    clearHostedDraft("owner-a", storage);
    expect(storage.getItem(hostedDraftKey("owner-a"))).toBeNull();
  });
});

describe("화면에 보이는 저장 오류 문구", () => {
  it("'동기화' 같은 어려운 말 대신 쉬운 말을 쓴다(주석은 그대로 둔다)", () => {
    for (const file of ["src/components/workspace-provider.tsx", "src/lib/supabase/workspace.ts"]) {
      // 주석 줄은 빼고, 남은 줄의 따옴표 글만 본다.
      const literals = readFileSync(resolve(process.cwd(), file), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
        .flatMap((line) => [...line.matchAll(/(["'`])(?:\\.|(?!\1).)*\1/g)].map((match) => match[0]));
      expect(literals.length, file).toBeGreaterThan(0);
      expect(literals.filter((text) => text.includes("동기화")), file).toEqual([]);
    }
  });
});

// 2026-12-08: 고객이 링크에서 착수 전 질문에 답하면 서버 문서 버전이 올라 제작자 저장이 충돌한다.
// 규칙: 서버가 바뀐 것이 '고객 답만 붙은 것'(그 질문의 customerAnswer·customerAnsweredAt·answeredAt만 달라짐)이면 수정 요청 덧붙임처럼 안전하게 합친다.
// 제작자가 같은 질문을 같은 때 바꿨으면 고객 답 세 칸은 서버 것을, 메모(note) 등 나머지는 제작자 것을 따른다.
describe("저장 충돌: 고객이 링크에서 보낸 답", () => {
  const answeredAt = "2026-08-16T01:00:00.000Z";

  function withCustomerAnswer(state: ReturnType<typeof createSeedState>, index: number, answer: string, at = answeredAt) {
    const next = clone(state);
    next.jobs[0] = answerBriefQuestions(next.jobs[0], [{ question: next.jobs[0].briefQuestions![index].question, answer }], at).job;
    return next;
  }

  it("서버에 고객 답만 붙었으면 '추가만'으로 보고, 제작자 쪽 변경과 고객 답을 둘 다 남긴다", () => {
    const previous = createSeedState("2026-08-15");
    const remote = withCustomerAnswer(previous, 0, "예약 받기");
    expect(isPublicRevisionAppendOnly(previous, remote)).toBe(true);

    const local = clone(previous);
    local.jobs[0] = { ...local.jobs[0], title: "이 기기에서 바꾼 제목" };
    local.jobs[0].briefQuestions![1] = { ...local.jobs[0].briefQuestions![1], note: "다른 질문 메모" };
    local.jobs[0].tasks[0].status = "done";

    const resolved = resolveHostedSaveConflict(previous, local, remote);
    expect(resolved.conflicts).toEqual([]);
    const job = resolved.state.jobs[0];
    expect(job.title).toBe("이 기기에서 바꾼 제목");
    expect(job.tasks[0].status).toBe("done");
    expect(job.briefQuestions![0]).toMatchObject({ customerAnswer: "예약 받기", customerAnsweredAt: answeredAt, answeredAt });
    expect(job.briefQuestions![1].note).toBe("다른 질문 메모");
  });

  it("제작자가 같은 질문의 메모와 '답 받음'을 같은 때 바꿨으면, 고객 답 세 칸은 서버 것을, 메모는 제작자 것을 따른다", () => {
    const previous = createSeedState("2026-08-15");
    const remote = withCustomerAnswer(previous, 0, "예약 받기");
    const local = clone(previous);
    const questionId = local.jobs[0].briefQuestions![0].id;
    local.jobs[0] = toggleBriefQuestion(setBriefQuestionNote(local.jobs[0], questionId, "전화로 들은 답"), questionId, "2026-08-16T02:00:00.000Z");

    const resolved = resolveHostedSaveConflict(previous, local, remote);
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.state.jobs[0].briefQuestions![0]).toEqual({
      ...previous.jobs[0].briefQuestions![0],
      note: "전화로 들은 답",
      customerAnswer: "예약 받기",
      customerAnsweredAt: answeredAt,
      answeredAt,
    });
  });

  it("서버 문서가 키 순서를 바꿔 돌려줘도(jsonb) 고객 답만 붙은 질문으로 알아본다", () => {
    const previous = createSeedState("2026-08-15");
    const remote = withCustomerAnswer(previous, 0, "예약 받기");
    const { answeredAt: at, customerAnswer, customerAnsweredAt, id, question } = remote.jobs[0].briefQuestions![0];
    remote.jobs[0].briefQuestions![0] = { id, answeredAt: at, question, customerAnswer, customerAnsweredAt };
    expect(isPublicRevisionAppendOnly(previous, remote)).toBe(true);
  });

  it("고객 답과 함께 다른 칸(다른 기기의 메모·질문 글·답 받은 시각만)이 바뀌었으면 '추가만'이 아니다", () => {
    const previous = createSeedState("2026-08-15");
    const noteChanged = withCustomerAnswer(previous, 0, "예약 받기");
    noteChanged.jobs[0].briefQuestions![0] = { ...noteChanged.jobs[0].briefQuestions![0], note: "다른 기기 메모" };
    expect(isPublicRevisionAppendOnly(previous, noteChanged)).toBe(false);

    // 다른 기기에서 '답 받음'만 체크한 것(고객 답 없음)은 고객 답이 붙은 게 아니다.
    const checkedElsewhere = clone(previous);
    checkedElsewhere.jobs[0] = toggleBriefQuestion(checkedElsewhere.jobs[0], checkedElsewhere.jobs[0].briefQuestions![0].id, answeredAt);
    expect(isPublicRevisionAppendOnly(previous, checkedElsewhere)).toBe(false);
  });

  it("다른 기기 변경과 고객 답이 함께 와 3갈래로 합칠 때도 같은 질문의 고객 답 세 칸은 서버 것을 따르고 충돌로 멈추지 않는다", () => {
    const previous = createSeedState("2026-08-15");
    const remote = withCustomerAnswer(previous, 0, "예약 받기");
    remote.jobs[0] = { ...remote.jobs[0], title: "다른 기기 제목" };
    expect(isPublicRevisionAppendOnly(previous, remote)).toBe(false);
    const local = clone(previous);
    const questionId = local.jobs[0].briefQuestions![0].id;
    local.jobs[0] = toggleBriefQuestion(setBriefQuestionNote(local.jobs[0], questionId, "이 기기 메모"), questionId, "2026-08-16T02:00:00.000Z");

    const resolved = resolveHostedSaveConflict(previous, local, remote);
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.state.jobs[0].title).toBe("다른 기기 제목");
    expect(resolved.state.jobs[0].briefQuestions![0]).toMatchObject({ note: "이 기기 메모", customerAnswer: "예약 받기", customerAnsweredAt: answeredAt, answeredAt });
  });

  it("제작자가 '답 받음'을 풀어 다시 묻는 중에 고객이 다시 답하면 새 답이 붙고, 같은 답이면 푼 상태를 되살리지 않는다", () => {
    const answered = withCustomerAnswer(createSeedState("2026-08-15"), 0, "예약");
    const questionId = answered.jobs[0].briefQuestions![0].id;
    // 제작자가 '답 받음'을 풀고 저장까지 끝낸 상태(고객 답은 남음).
    const reopened = clone(answered);
    reopened.jobs[0] = toggleBriefQuestion(reopened.jobs[0], questionId, "2026-08-16T03:00:00.000Z");

    const reanswered = withCustomerAnswer(reopened, 0, "예약과 소개", "2026-08-16T04:00:00.000Z");
    expect(isPublicRevisionAppendOnly(reopened, reanswered)).toBe(true);
    const local = clone(reopened);
    local.jobs[0] = setBriefQuestionNote(local.jobs[0], questionId, "메모");
    const resolved = resolveHostedSaveConflict(reopened, local, reanswered);
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.state.jobs[0].briefQuestions![0]).toMatchObject({ note: "메모", customerAnswer: "예약과 소개", answeredAt: "2026-08-16T04:00:00.000Z" });

    // 서버에 새 고객 요청만 붙고, 이 기기는 '답 받음'을 풀었다: 고객 답이 같으니 푼 상태를 그대로 둔다.
    const local2 = clone(answered);
    local2.jobs[0] = toggleBriefQuestion(local2.jobs[0], questionId, "2026-08-16T03:00:00.000Z");
    const remote2 = clone(answered);
    remote2.jobs[0] = recordRevision(remote2.jobs[0], { revisionId: "r_public", source: "public", body: "새 고객 요청", submittedAt: "2026-08-16T05:00:00.000Z" }).job;
    const resolved2 = resolveHostedSaveConflict(answered, local2, remote2);
    expect(resolved2.conflicts).toEqual([]);
    expect(resolved2.state.jobs[0].briefQuestions![0].answeredAt).toBeUndefined();
    expect(resolved2.state.jobs[0].briefQuestions![0].customerAnswer).toBe("예약");
  });

  // 리뷰 MEDIUM 1 재현 순서: 초안 base에 답 없음 → 고객 답 → 화면에 얹힘 → 제작자가 '답 받음' 풂 → 복구 합치기.
  it("이 기기가 서버와 같은 고객 답을 이미 받아 '답 받음'을 풀었으면, 3갈래 합치기가 푼 상태를 되돌리지 않는다", () => {
    const base = createSeedState("2026-08-15");
    const remote = withCustomerAnswer(base, 0, "예약 받기");
    const questionId = remote.jobs[0].briefQuestions![0].id;
    const local = clone(remote);
    local.jobs[0] = toggleBriefQuestion(local.jobs[0], questionId, "2026-08-16T02:00:00.000Z");
    expect(local.jobs[0].briefQuestions![0].answeredAt).toBeUndefined();

    const merged = mergeConcurrentWorkspaceState(base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.state.jobs[0].briefQuestions![0].answeredAt).toBeUndefined();
    expect(merged.state.jobs[0].briefQuestions![0]).toMatchObject({ customerAnswer: "예약 받기", customerAnsweredAt: answeredAt });
  });

  it("이 기기 답이 서버 것보다 옛것이면(또는 없으면) 3갈래 합치기는 서버의 새 답을 가져온다", () => {
    const base = withCustomerAnswer(createSeedState("2026-08-15"), 0, "예약");
    const questionId = base.jobs[0].briefQuestions![0].id;
    const reopened = clone(base);
    reopened.jobs[0] = toggleBriefQuestion(reopened.jobs[0], questionId, "2026-08-16T02:00:00.000Z");
    const remote = withCustomerAnswer(reopened, 0, "예약과 소개", "2026-08-16T04:00:00.000Z");
    remote.jobs[0] = { ...remote.jobs[0], title: "다른 기기 제목" };
    const local = clone(reopened);
    local.jobs[0] = setBriefQuestionNote(local.jobs[0], questionId, "메모");

    const merged = mergeConcurrentWorkspaceState(reopened, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.state.jobs[0].briefQuestions![0]).toMatchObject({ note: "메모", customerAnswer: "예약과 소개", answeredAt: "2026-08-16T04:00:00.000Z" });
  });

  it("'답 지우기'로 지운 답은 어느 합치기 경로에서도 서버에 남은 같은 시각의 답으로 되살아나지 않는다", () => {
    const answered = withCustomerAnswer(createSeedState("2026-08-15"), 0, "예약 받기");
    const questionId = answered.jobs[0].briefQuestions![0].id;
    const cleared = clone(answered);
    cleared.jobs[0] = clearBriefCustomerAnswer(cleared.jobs[0], questionId, "2026-08-16T03:00:00.000Z");
    const expectCleared = (state: ReturnType<typeof createSeedState>) => {
      expect(state.jobs[0].briefQuestions![0].customerAnswer).toBeUndefined();
      expect(state.jobs[0].briefQuestions![0].customerAnsweredAt).toBeUndefined();
      expect(state.jobs[0].briefQuestions![0].answeredAt).toBe(answeredAt);
    };

    // 1) 저장 대기열: 마지막으로 맞춘 서버본에 답이 남아 있어도.
    expectCleared(preserveQueuedRevisionEvidence(cleared, cleared, answered));
    // 2) 서버에 새 고객 요청만 붙은 '추가만' 경로.
    const withRequest = clone(answered);
    withRequest.jobs[0] = recordRevision(withRequest.jobs[0], { revisionId: "r_public", source: "public", body: "새 요청", submittedAt: "2026-08-16T05:00:00.000Z" }).job;
    const appendOnly = resolveHostedSaveConflict(answered, cleared, withRequest);
    expect(appendOnly.conflicts).toEqual([]);
    expectCleared(appendOnly.state);
    // 3) 3갈래: base에 답이 있을 때와 없을 때(초안 base가 답보다 옛것).
    const changedElsewhere = clone(answered);
    changedElsewhere.jobs[0] = { ...changedElsewhere.jobs[0], title: "다른 기기 제목" };
    const threeWay = mergeConcurrentWorkspaceState(answered, cleared, changedElsewhere);
    expect(threeWay.conflicts).toEqual([]);
    expectCleared(threeWay.state);
    const olderBase = mergeConcurrentWorkspaceState(createSeedState("2026-08-15"), cleared, changedElsewhere);
    expect(olderBase.conflicts).toEqual([]);
    expectCleared(olderBase.state);
  });

  it("새 답을 본 시각(customerAnswerSeenAt)은 제작자 값이라 두 기기가 따로 적어도 충돌하지 않고 늦은 값을 남긴다", () => {
    const answered = withCustomerAnswer(createSeedState("2026-08-15"), 0, "예약 받기");
    const local = clone(answered);
    local.jobs[0].briefQuestions![0] = { ...local.jobs[0].briefQuestions![0], customerAnswerSeenAt: "2026-08-16T01:00:00.000Z" };
    const remote = clone(answered);
    remote.jobs[0].briefQuestions![0] = { ...remote.jobs[0].briefQuestions![0], customerAnswerSeenAt: "2026-08-16T02:00:00.000Z" };
    const merged = mergeConcurrentWorkspaceState(answered, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.state.jobs[0].briefQuestions![0].customerAnswerSeenAt).toBe("2026-08-16T02:00:00.000Z");

    // 서버에 고객 답만 붙은 '추가만' 경로에서도 이 기기가 적은 본 시각은 남는다.
    const previous = createSeedState("2026-08-15");
    const remoteAnswer = withCustomerAnswer(previous, 0, "예약 받기");
    const seenLocal = clone(previous);
    seenLocal.jobs[0].briefQuestions![1] = { ...seenLocal.jobs[0].briefQuestions![1], customerAnswerSeenAt: "2026-08-10T00:00:00.000Z" };
    const resolved = resolveHostedSaveConflict(previous, seenLocal, remoteAnswer);
    expect(resolved.state.jobs[0].briefQuestions![1].customerAnswerSeenAt).toBe("2026-08-10T00:00:00.000Z");
  });

  it("저장을 기다리던 옛 편집본이 서버에 붙은 고객 답을 지우지 않는다", () => {
    const previous = createSeedState("2026-08-15");
    const queued = clone(previous);
    queued.jobs[0] = { ...queued.jobs[0], title: "기다리던 편집" };
    const lastSynced = withCustomerAnswer(previous, 0, "예약 받기");
    const saved = preserveQueuedRevisionEvidence(queued, queued, lastSynced);
    expect(saved.jobs[0].title).toBe("기다리던 편집");
    expect(saved.jobs[0].briefQuestions![0].customerAnswer).toBe("예약 받기");
  });
});
