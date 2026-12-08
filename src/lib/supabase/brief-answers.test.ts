import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { answerBriefQuestions, clearBriefCustomerAnswer } from "@/lib/domain";
import { createSeedState } from "@/lib/store";
import { mergeRemoteRevisionEvidence, submitHostedBriefAnswers } from "./workspace";

const token = "a".repeat(43);
const answers = [{ question: "하고 싶은 일은?", answer: "예약 받기" }];

function clientWith(result: { data: unknown; error: unknown }) {
  const rpc = vi.fn(async () => result);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

// 2026-12-08: 고객 링크에서 착수 전 질문에 바로 답하기(2단계)의 서버 함수.
describe("고객 링크 답 보내기 함수(submit_workspace_brief_answers)", () => {
  const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/20261208120000_public_brief_answers.sql"), "utf8");

  it("익명 방문자에게 이 함수만 열고, 원장 테이블·포털의 수정 요청 카운터는 건드리지 않는다", () => {
    expect(sql).toContain("security definer");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("revoke all on function public.submit_workspace_brief_answers(text, jsonb, uuid) from public;");
    expect(sql).toContain("grant execute on function public.submit_workspace_brief_answers(text, jsonb, uuid) to anon, authenticated, service_role;");
    expect(sql).not.toMatch(/insert into public\.workspace_revision_requests/);
    expect(sql).not.toMatch(/hourly_count\s*=|daily_count\s*=|last_submission_at\s*=/);
    // 고객 링크 조회 함수는 다시 만들지 않는다.
    expect(sql).not.toMatch(/create (or replace )?function public\.get_workspace_revision_view/);
  });

  it("보낸 질문·답과 중복 방지 키를 그대로 넘기고, 적은 개수를 돌려준다", async () => {
    const { client, rpc } = clientWith({ data: [{ answered: 1, submitted_at: "2026-12-08T01:00:00.000Z" }], error: null });
    await expect(submitHostedBriefAnswers(client, { token, answers, idempotencyKey: "key-1" }))
      .resolves.toEqual({ status: "ok", answered: 1 });
    expect(rpc).toHaveBeenCalledWith("submit_workspace_brief_answers", { p_token: token, p_answers: answers, p_idempotency_key: "key-1" });
  });

  it("모두 못 찾은 답(0개)도 오류가 아니라 0으로 돌려준다", async () => {
    const { client } = clientWith({ data: [{ answered: 0, submitted_at: "2026-12-08T01:00:00.000Z" }], error: null });
    await expect(submitHostedBriefAnswers(client, { token, answers })).resolves.toEqual({ status: "ok", answered: 0 });
  });

  it.each([
    ["PGRST202", "Could not find the function public.submit_workspace_brief_answers"],
    ["42883", "function public.submit_workspace_brief_answers does not exist"],
  ])("함수가 아직 없는 옛 DB(%s)면 오류 대신 '지원 안 함'을 돌려준다", async (code, message) => {
    const { client } = clientWith({ data: null, error: { code, message } });
    await expect(submitHostedBriefAnswers(client, { token, answers })).resolves.toEqual({ status: "unsupported" });
  });

  it("함수 안에서 다른 함수가 없어 난 42883(오류 문구에 이 함수 이름이 없음)은 '지원 안 함'으로 삼키지 않는다", async () => {
    const { client } = clientWith({ data: null, error: { code: "42883", message: "function extensions.digest(text, unknown) does not exist" } });
    await expect(submitHostedBriefAnswers(client, { token, answers })).rejects.toThrowError("답을 보내지 못했어요.");
  });

  it("하루 횟수는 그날 서울 0시~다음 0시의 범위로 센다(인덱스 범위 검색)", () => {
    expect(sql).not.toMatch(/submitted_at at time zone 'Asia\/Seoul'\)::date\s*=/);
    expect(sql).toMatch(/submission\.submitted_at >= v_day_start\s+and submission\.submitted_at < v_day_start \+ interval '1 day'/);
  });

  it.each([
    ["rate_limited", "요청이 너무 빨라요. 잠시 뒤 다시 시도해주세요."],
    ["invalid_brief_answers", "답은 질문마다 500자까지 적어 주세요."],
    ["invalid_revision_link", "답을 보내지 못했어요. 링크 상태를 확인하고 다시 보내 주세요."],
    ["idempotency_conflict", "답을 보내지 못했어요. 링크 상태를 확인하고 다시 보내 주세요."],
  ])("서버 오류 %s는 고객이 읽을 문장으로 바꾼다", async (code, text) => {
    const { client } = clientWith({ data: null, error: { code: "P0001", message: code } });
    await expect(submitHostedBriefAnswers(client, { token, answers })).rejects.toThrowError(text);
  });
});

// 2026-12-08: 저장 충돌을 합칠 때 서버에 새로 붙은 고객 답도 이 기기 편집 위에 얹는다(고객 답 칸은 서버, 나머지는 이 기기).
describe("고객 답 합치기(mergeRemoteRevisionEvidence)", () => {
  it("서버본에만 있는 새 고객 답을 붙이고, 이 기기의 메모·다른 편집은 그대로 둔다", () => {
    const local = createSeedState("2026-08-15");
    const remote = structuredClone(local);
    const question = local.jobs[0].briefQuestions![0];
    local.jobs[0].briefQuestions![0] = { ...question, note: "이 기기 메모" };
    local.jobs[0].tasks[0].status = "done";
    remote.jobs[0] = answerBriefQuestions(remote.jobs[0], [{ question: question.question, answer: "예약 받기" }], "2026-08-16T00:00:00.000Z").job;

    const merged = mergeRemoteRevisionEvidence(local, remote);
    expect(merged.jobs[0].briefQuestions![0]).toEqual({
      ...question,
      note: "이 기기 메모",
      customerAnswer: "예약 받기",
      customerAnsweredAt: "2026-08-16T00:00:00.000Z",
      answeredAt: "2026-08-16T00:00:00.000Z",
    });
    expect(merged.jobs[0].tasks[0].status).toBe("done");
  });

  it("같은 고객 답이 이미 있으면 그대로 두어, 제작자가 푼 '답 받음'을 되살리지 않는다", () => {
    const base = createSeedState("2026-08-15");
    base.jobs[0] = answerBriefQuestions(base.jobs[0], [{ question: base.jobs[0].briefQuestions![0].question, answer: "예약" }], "2026-08-16T00:00:00.000Z").job;
    const remote = structuredClone(base);
    const local = structuredClone(base);
    // 제작자가 '답 받음'을 풀었다(고객 답은 남음).
    const reopened = { ...local.jobs[0].briefQuestions![0] };
    delete reopened.answeredAt;
    local.jobs[0].briefQuestions![0] = reopened;

    const merged = mergeRemoteRevisionEvidence(local, remote);
    expect(merged.jobs[0]).toBe(local.jobs[0]);
    expect(merged.jobs[0].briefQuestions![0].answeredAt).toBeUndefined();
  });

  it("제작자가 '답 지우기'로 지운 답은 서버에 같은 시각의 답이 남아 있어도 되살리지 않고, 더 늦은 새 답만 붙인다", () => {
    const at = "2026-08-16T00:00:00.000Z";
    const base = createSeedState("2026-08-15");
    const question = base.jobs[0].briefQuestions![0];
    base.jobs[0] = answerBriefQuestions(base.jobs[0], [{ question: question.question, answer: "예약" }], at).job;
    const local = structuredClone(base);
    local.jobs[0] = clearBriefCustomerAnswer(local.jobs[0], question.id, "2026-08-16T01:00:00.000Z");
    const remote = structuredClone(base);

    const merged = mergeRemoteRevisionEvidence(local, remote);
    expect(merged.jobs[0]).toBe(local.jobs[0]);
    expect(merged.jobs[0].briefQuestions![0].customerAnswer).toBeUndefined();

    // 고객이 나중에 다시 답했으면(작업자가 다른 기기에서 '답 받음'을 푼 뒤) 그 답은 붙는다.
    const later = "2026-08-17T00:00:00.000Z";
    const reopened = structuredClone(remote);
    reopened.jobs[0].briefQuestions![0] = { id: question.id, question: question.question, customerAnswer: "예약", customerAnsweredAt: at };
    reopened.jobs[0] = answerBriefQuestions(reopened.jobs[0], [{ question: question.question, answer: "새 답" }], later).job;
    expect(mergeRemoteRevisionEvidence(local, reopened).jobs[0].briefQuestions![0]).toMatchObject({ customerAnswer: "새 답", customerAnsweredAt: later });
  });

  it("서버본에 '답 받음' 시각이 없으면(다른 기기가 풂) 새 고객 답을 붙여도 이 기기의 '답 받음' 체크는 지우지 않는다", () => {
    const local = createSeedState("2026-08-15");
    const question = local.jobs[0].briefQuestions![0];
    local.jobs[0].briefQuestions![0] = { ...question, answeredAt: "2026-08-16T05:00:00.000Z" };
    const remote = createSeedState("2026-08-15");
    remote.jobs[0].briefQuestions![0] = { ...question, customerAnswer: "예약", customerAnsweredAt: "2026-08-16T01:00:00.000Z" };

    const merged = mergeRemoteRevisionEvidence(local, remote);
    expect(merged.jobs[0].briefQuestions![0]).toMatchObject({ customerAnswer: "예약", answeredAt: "2026-08-16T05:00:00.000Z" });
  });

  it("고객 답을 얹을 때 일감 갱신 시각은 두 쪽 가운데 더 늦은 값이다", () => {
    const local = createSeedState("2026-08-15");
    local.jobs[0] = { ...local.jobs[0], updatedAt: "2026-08-20T00:00:00.000Z" };
    const remote = createSeedState("2026-08-15");
    remote.jobs[0] = answerBriefQuestions(remote.jobs[0], [{ question: remote.jobs[0].briefQuestions![0].question, answer: "예약" }], "2026-08-16T00:00:00.000Z").job;
    expect(mergeRemoteRevisionEvidence(local, remote).jobs[0].updatedAt).toBe("2026-08-20T00:00:00.000Z");
    const older = structuredClone(local);
    older.jobs[0] = { ...older.jobs[0], updatedAt: "2026-08-15T00:00:00.000Z" };
    expect(mergeRemoteRevisionEvidence(older, remote).jobs[0].updatedAt).toBe("2026-08-16T00:00:00.000Z");
  });
});
