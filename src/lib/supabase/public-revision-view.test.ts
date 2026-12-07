import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getHostedPublicRevisionSummary } from "./workspace";

const sql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20261031110217_public_revision_view.sql"),
  "utf8",
);

const token = "a".repeat(43);

function clientWith(responses: Record<string, { data: unknown; error: unknown }>) {
  const rpc = vi.fn(async (name: string) => responses[name] ?? { data: null, error: { message: "missing" } });
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("고객 링크 공개 RPC(get_workspace_revision_view)", () => {
  it("익명 방문자에게 이 함수만 좁게 열고, 할 일 이름·금액은 내보내지 않는다", () => {
    expect(sql).toContain("security definer");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(sql).toContain("grant execute on function public.get_workspace_revision_view(text) to anon, authenticated");
    expect(sql).toContain("and job ->> 'revisionPortalToken' = p_token");
    expect(sql).toContain("and job ->> 'status' = 'active'");
    expect(sql).not.toMatch(/'amount'|'estimatedCost'|'margin'|'clientLabel'|'links'/);
    expect(sql).not.toMatch(/task ->> 'title'/);
  });

  it("작업자 이름은 설정에 적은 값만, 40자로 잘라 내보낸다", () => {
    expect(sql).toContain("v_settings ->> 'publicWorkerName'");
    expect(sql).toContain("left(btrim(");
    expect(sql).not.toContain("display_name");
  });
});

// 고객 화면은 '예외 = 불러오기 실패', 'null = 꺼졌거나 없는 링크'로 갈라 안내한다. 이 구분이 바뀌면 화면 안내가 틀어진다.
describe("고객 링크 요약: 실패와 없는 링크의 구분", () => {
  it("두 서버 함수가 모두 오류를 주면(통신 오류 등) 예외를 던진다", async () => {
    const { client, rpc } = clientWith({
      get_workspace_revision_view: { data: null, error: { message: "TypeError: Failed to fetch" } },
      get_workspace_revision_summary: { data: null, error: { message: "TypeError: Failed to fetch" } },
    });

    await expect(getHostedPublicRevisionSummary(client, token)).rejects.toThrow("고객 화면을 불러오지 못했어요.");
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("서버가 오류 없이 빈 결과를 주면(끈 링크·다시 만든 링크·틀린 주소) 예외 없이 null을 준다", async () => {
    const { client } = clientWith({ get_workspace_revision_view: { data: [], error: null } });

    await expect(getHostedPublicRevisionSummary(client, token)).resolves.toBeNull();
  });
});

describe("확정된 추가 작업 migration(20261117120000)", () => {
  const addonSql = readFileSync(
    resolve(process.cwd(), "supabase/migrations/20261117120000_public_revision_addons.sql"),
    "utf8",
  );
  const row = { job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2, due_date: "2026-12-15", tasks_total: 4, tasks_done: 1, has_open_revision: false, worker_name: null };

  it("확정된 것만 세고, 금액·원가·추가 작업 이름은 내보내지 않는다", () => {
    expect(addonSql).toContain("addons_confirmed integer");
    expect(addonSql).toContain("addon_days integer");
    expect(addonSql).toContain("addon ->> 'status' = 'confirmed'");
    expect(addonSql).not.toMatch(/amountDelta|estimatedCostDelta|'amount'|'margin'|addon ->> 'title'/);
    expect(addonSql).toContain("security definer");
    expect(addonSql).toContain("set search_path = ''");
    expect(addonSql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(addonSql).toContain("notify pgrst, 'reload schema'");
  });

  it("서버가 준 건수·기간을 읽는다", async () => {
    const { client } = clientWith({ get_workspace_revision_view: { data: [{ ...row, addons_confirmed: 2, addon_days: 5 }], error: null } });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.addonsConfirmed).toBe(2);
    expect(summary?.addonDays).toBe(5);
  });

  it("옛 서버(열 없음)면 비워 둔다. 이상한 값(음수·소수·글자)은 0으로 본다", async () => {
    const old = clientWith({ get_workspace_revision_view: { data: [row], error: null } });
    const oldSummary = await getHostedPublicRevisionSummary(old.client, token);
    expect(oldSummary?.addonsConfirmed).toBeUndefined();
    expect(oldSummary?.addonDays).toBeUndefined();

    const odd = clientWith({ get_workspace_revision_view: { data: [{ ...row, addons_confirmed: -3, addon_days: "많이" }], error: null } });
    const oddSummary = await getHostedPublicRevisionSummary(odd.client, token);
    expect(oddSummary?.addonsConfirmed).toBe(0);
    expect(oddSummary?.addonDays).toBe(0);
  });
});

// 2026-11-18: 작업자가 카톡·전화로 받아 직접 적은 요청도 고객 화면 목록에 보인다. 원문은 내보내지 않는다.
describe("직접 적은 요청 migration(20261118120000)", () => {
  const manualSql = readFileSync(
    resolve(process.cwd(), "supabase/migrations/20261118120000_public_revision_manual_requests.sql"),
    "utf8",
  );
  const viewSql = manualSql.slice(manualSql.indexOf("create function public.get_workspace_revision_view"));
  const row = { job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2, due_date: null, tasks_total: 4, tasks_done: 1, has_open_revision: true, worker_name: null };

  it("반환 열은 직전 판과 같고, 좁은 권한·고정 search_path·토큰 검증·20건 제한을 지킨다", () => {
    const columnsOf = (sql: string) => /returns table\(([\s\S]*?)\)\s*language/.exec(sql)?.[1].replace(/\s+/g, " ").trim();
    const previous = readFileSync(resolve(process.cwd(), "supabase/migrations/20261117120000_public_revision_addons.sql"), "utf8");
    expect(columnsOf(manualSql)).toBeDefined();
    expect(columnsOf(manualSql)).toBe(columnsOf(previous));
    expect(viewSql).toContain("security definer");
    expect(viewSql).toContain("set search_path = ''");
    expect(manualSql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(manualSql).toContain("grant execute on function public.get_workspace_revision_view(text) to anon, authenticated, service_role");
    expect(viewSql).toContain("portal.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')");
    expect(viewSql).toContain("and job ->> 'revisionPortalToken' = p_token");
    expect(viewSql).toContain("limit 20");
    expect(manualSql.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it("직접 적은 요청은 원문 없이 정해진 경로 값만 내보내고, 메모·이름·참고 링크·금액은 없다", () => {
    expect(viewSql).toContain("revision ->> 'source' in ('public', 'manual')");
    expect(viewSql).toContain("'body', case when revision ->> 'source' = 'public' then left(btrim(revision ->> 'body'), 4000) end");
    expect(viewSql).toContain("revision ->> 'channel' in ('kakao', 'kmong', 'soomgo', 'instagram', 'discord', 'phone')");
    expect(viewSql).toContain("else 'other'");
    expect(viewSql).not.toMatch(/'revertReason'|'clientLabel'|'referenceUrl'|'amount'|'estimatedCost'|'margin'|'links'|amountDelta|estimatedCostDelta|addon ->> 'title'/);
    expect(viewSql).not.toMatch(/task ->> 'title'/);
  });

  // 2026-11-18 코드 리뷰: 되돌린 직접 기록은 빼고(20건은 뺀 뒤에 셈), 정렬은 앱의 toISOString 모양만 쓴다. 표시용 시각 검사는 직전 판 그대로.
  it("되돌린 직접 기록은 limit 20보다 먼저 빼고, 정렬에는 .sssZ 모양만 쓴다", () => {
    // Windows 작업 사본은 줄 끝이 CRLF일 수 있어 맞춰서 본다.
    const view = viewSql.replace(/\r\n/g, "\n");
    const filter = "and not (revision ->> 'source' = 'manual' and revision ? 'revertedAt')";
    expect(view).toContain(filter);
    expect(view.indexOf("limit 20\n      ) as recent")).toBeGreaterThan(view.indexOf(filter));
    expect(view).toContain("c_sort_iso constant text := '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$';");
    expect(view).toContain("when coalesce(revision ->> 'submittedAt', '') ~ c_sort_iso then revision ->> 'submittedAt'");
    const previous = readFileSync(resolve(process.cwd(), "supabase/migrations/20261117120000_public_revision_addons.sql"), "utf8");
    const isoOf = (sql: string) => /c_iso constant text := '([^']+)';/.exec(sql)?.[1];
    expect(isoOf(manualSql)).toBeDefined();
    expect(isoOf(manualSql)).toBe(isoOf(previous));
    expect(view).toContain("'submittedAt', case\n            when coalesce(revision ->> 'submittedAt', '') ~ c_iso then revision ->> 'submittedAt'");
  });

  it("서버가 준 직접 적은 요청은 받은 경로만 읽고, 원문이 실려 와도 버린다. 모르는 경로는 '기타'로 본다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{
          ...row,
          requests: [
            { status: "done", sequence: 2, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "kakao" },
            { status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "고객이 쓴 요청" },
            { status: "pending", source: "manual", channel: "카톡 010-1234-5678", body: "작업자 메모가 실려 옴" },
            { status: "rejected", source: "manual" },
            { status: "void", source: "manual", channel: "phone" },
          ],
        }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.requests).toEqual([
      { status: "done", sequence: 2, submittedAt: "2026-11-18T03:00:00.000Z", source: "manual", channel: "kakao" },
      { status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "고객이 쓴 요청" },
      { status: "pending", source: "manual", channel: "other" },
      { status: "rejected", source: "manual", channel: "other" },
    ]);
    expect(JSON.stringify(summary?.requests)).not.toMatch(/작업자 메모|010-/);
  });

  it("옛 서버(source 없음)의 목록은 지금처럼 고객 링크 요청으로 읽는다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{ ...row, requests: [{ status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "문구 수정" }] }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.requests).toEqual([{ status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "문구 수정" }]);
  });

  it("고객 링크 요청 항목에 channel이 실려 와도 읽지 않는다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{ ...row, requests: [{ status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "문구 수정", channel: "kakao" }] }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.requests).toEqual([{ status: "pending", submittedAt: "2026-11-17T03:00:00.000Z", body: "문구 수정" }]);
    expect(summary?.requests?.[0]).not.toHaveProperty("channel");
  });
});

// 2026-12-07: 고객 링크에 아직 답을 받지 않은 착수 전 질문을 보인다(1단계, 보여 주기만). 작업자 메모(note)·질문 id는 내보내지 않는다.
describe("착수 전 질문 migration(20261207120000)", () => {
  const read = (name: string) => readFileSync(resolve(process.cwd(), "supabase/migrations", name), "utf8").replace(/\r\n/g, "\n");
  const briefSql = read("20261207120000_public_revision_brief_pending.sql");
  const previousSql = read("20261118120000_public_revision_manual_requests.sql");
  const viewSql = briefSql.slice(briefSql.indexOf("create function public.get_workspace_revision_view"));
  const row = { job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2, due_date: null, tasks_total: 4, tasks_done: 1, has_open_revision: true, worker_name: null };

  it("반환 열은 직전 판 맨 끝에 brief_pending text[] 하나만 더하고, 좁은 권한·고정 search_path·토큰 검증을 지킨다", () => {
    const columnsOf = (sql: string) => /returns table\(([\s\S]*?)\)\s*language/.exec(sql)?.[1].replace(/\s+/g, " ").trim();
    expect(columnsOf(previousSql)).toBeDefined();
    expect(columnsOf(briefSql)).toBe(`${columnsOf(previousSql)}, brief_pending text[]`);
    expect(briefSql).toContain("drop function if exists public.get_workspace_revision_view(text);");
    expect(viewSql).toContain("security definer");
    expect(viewSql).toContain("set search_path = ''");
    expect(briefSql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(briefSql).toContain("grant execute on function public.get_workspace_revision_view(text) to anon, authenticated, service_role");
    expect(briefSql.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it("직전 판 함수 본문(다른 열 계산)은 한 글자도 바꾸지 않고 그 뒤에 brief_pending 계산만 붙인다", () => {
    const bodyOf = (sql: string) => {
      const start = sql.indexOf("language plpgsql");
      const end = sql.indexOf("~ '^[0-9]{1,4}$')", start) + "~ '^[0-9]{1,4}$')".length;
      return sql.slice(start, end);
    };
    expect(bodyOf(previousSql).length).toBeGreaterThan(1000);
    expect(bodyOf(briefSql)).toBe(bodyOf(previousSql));
  });

  it("진행 중 일감에서만, 답 안 받은 질문 글만 순서대로 5개·80자로 내보내고 메모·id는 없다", () => {
    const brief = viewSql.slice(viewSql.indexOf("~ '^[0-9]{1,4}$')"));
    expect(brief).toContain("when v_status = 'active'");
    expect(brief).toContain("jsonb_typeof(v_job -> 'briefQuestions') = 'array'");
    expect(brief).toContain("jsonb_typeof(item -> 'question') = 'string'");
    expect(brief).toContain("coalesce(item ->> 'answeredAt', '') = ''");
    expect(brief).toContain("left(btrim(item ->> 'question'), 80)");
    expect(brief).toContain("order by position");
    expect(brief).toContain("limit 5");
    expect(brief).toContain("'{}'::text[]");
    expect(viewSql).not.toMatch(/'note'|item ->> 'id'|item -> 'id'/);
  });

  it("서버가 준 남은 질문을 읽고, 빈 글·글이 아닌 값은 버리고 5개까지만 둔다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{ ...row, intake_pending: [], brief_pending: ["하고 싶은 일은?", "", 3, "  ", null, "둘", "셋", "넷", "다섯", "여섯"] }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.briefPending).toEqual(["하고 싶은 일은?", "둘", "셋", "넷", "다섯"]);
  });

  it("옛 서버(열 없음)·옛 요약 함수로 되돌아간 경우에는 남은 질문을 비워 둔다(화면은 그리지 않음)", async () => {
    const old = clientWith({ get_workspace_revision_view: { data: [{ ...row, intake_pending: ["참고 이미지"] }], error: null } });
    const oldSummary = await getHostedPublicRevisionSummary(old.client, token);
    expect(oldSummary?.intakePending).toEqual(["참고 이미지"]);
    expect(oldSummary?.briefPending).toBeUndefined();

    const fallback = clientWith({
      get_workspace_revision_view: { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
      get_workspace_revision_summary: {
        data: [{ job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2 }],
        error: null,
      },
    });
    const fallbackSummary = await getHostedPublicRevisionSummary(fallback.client, token);
    expect(fallbackSummary?.briefPending).toBeUndefined();

    const odd = clientWith({ get_workspace_revision_view: { data: [{ ...row, brief_pending: "질문" }], error: null } });
    expect((await getHostedPublicRevisionSummary(odd.client, token))?.briefPending).toBeUndefined();
  });
});

describe("수정 완료 때 차감 migration(20261101140000)", () => {
  const pendingSql = readFileSync(
    resolve(process.cwd(), "supabase/migrations/20261101140000_revision_pending_and_intake.sql"),
    "utf8",
  );

  it("공개 제출은 확인 대기로만 기록하고 접수할 때 횟수를 세지 않는다", () => {
    expect(pendingSql).toContain("'usage', 'pending'");
    expect(pendingSql).toContain("check (usage in ('pending', 'used', 'extra_scope'))");
    expect(pendingSql).not.toContain("then 'used' else 'extra_scope'");
  });

  it("다시 만든 고객 조회 함수도 좁게 열고, 금액·연락처·할 일 이름은 내보내지 않는다", () => {
    // 같은 파일의 제출 함수는 고객이 적은 이름(clientLabel)을 원래대로 기록하므로, 조회 함수 부분만 본다.
    const viewSql = pendingSql.slice(pendingSql.indexOf("create function public.get_workspace_revision_view"));
    expect(viewSql.length).toBeGreaterThan(100);
    expect(viewSql).toContain("security definer");
    expect(viewSql).toContain("set search_path = ''");
    expect(viewSql).toContain("grant execute on function public.get_workspace_revision_view(text) to anon, authenticated");
    expect(viewSql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(viewSql).not.toMatch(/'amount'|'estimatedCost'|'margin'|'clientLabel'|'links'/);
    expect(viewSql).not.toMatch(/task ->> 'title'/);
    // 받을 자료는 이름만, 개수·길이를 잘라서 내보낸다.
    expect(viewSql).toContain("left(btrim(item ->> 'label'), 80)");
    expect(viewSql).toContain("limit 20");
  });
});

describe("완료 화면·요청 목록 migration(20261103120000)", () => {
  const statusSql = readFileSync(
    resolve(process.cwd(), "supabase/migrations/20261103120000_public_revision_status.sql"),
    "utf8",
  );
  const viewSql = statusSql.slice(statusSql.indexOf("create function public.get_workspace_revision_view"));

  it("조회 함수만 다시 만들고, 좁은 권한·고정 search_path를 지킨다", () => {
    expect(viewSql.length).toBeGreaterThan(100);
    expect(statusSql).toContain("drop function if exists public.get_workspace_revision_view(text);");
    expect(viewSql).toContain("security definer");
    expect(viewSql).toContain("set search_path = ''");
    expect(viewSql).toContain("revoke all on function public.get_workspace_revision_view(text) from public");
    expect(viewSql).toContain("grant execute on function public.get_workspace_revision_view(text) to anon, authenticated");
    // 제출 함수는 건드리지 않는다(완료된 링크로는 여전히 제출할 수 없다).
    expect(statusSql).not.toContain("submit_workspace_revision_request");
  });

  it("완료된 일감은 지금 토큰·작업자가 켜 둔 링크일 때만 보여 주고, 끈 링크·재발급 전 토큰은 막는다", () => {
    expect(viewSql).toContain("portal.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')");
    expect(viewSql).toContain("and job ->> 'revisionPortalToken' = p_token");
    expect(viewSql).toContain("and coalesce((job ->> 'revisionPortalEnabled')::boolean, false)");
    expect(viewSql).toContain("(job ->> 'status' = 'active' and portal.enabled)");
    expect(viewSql).toContain("job ->> 'status' = 'completed'");
    expect(viewSql).not.toContain("'archived'");
  });

  it("요청 목록은 고객 링크 요청의 원문·상태만 내보내고, 작업자 메모·이름·채널·금액은 없다", () => {
    expect(viewSql).toContain("revision ->> 'source' = 'public'");
    expect(viewSql).not.toMatch(/'revertReason'|'clientLabel'|'channel'|'referenceUrl'|'amount'|'estimatedCost'|'margin'|'links'/);
    expect(viewSql).not.toMatch(/task ->> 'title'/);
    expect(viewSql).toContain("limit 20");
  });
});

describe("getHostedPublicRevisionSummary", () => {
  it("새 함수가 있으면 마감·진행·이름까지 읽는다", async () => {
    const { client, rpc } = clientWith({
      get_workspace_revision_view: {
        data: [{
          job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2,
          due_date: "2026-11-12", tasks_total: 4, tasks_done: 2, has_open_revision: true, worker_name: "열매 디자인",
        }],
        error: null,
      },
    });
    await expect(getHostedPublicRevisionSummary(client, token)).resolves.toEqual({
      jobKey: "job_1", title: "랜딩", packageName: "기본", included: 3, used: 1, remaining: 2,
      dueDate: "2026-11-12", tasksTotal: 4, tasksDone: 2, hasOpenRevision: true, workerName: "열매 디자인",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("새 함수가 없는 DB에서는 기존 요약 함수로 되돌아가고, 진행 정보는 비워 둔다", async () => {
    const { client, rpc } = clientWith({
      get_workspace_revision_view: { data: null, error: { code: "PGRST202", message: "Could not find the function" } },
      get_workspace_revision_summary: {
        data: [{ job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2 }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary).toEqual({ jobKey: "job_1", title: "랜딩", packageName: "기본", included: 3, used: 1, remaining: 2 });
    expect(summary?.tasksTotal).toBeUndefined();
    expect(rpc).toHaveBeenNthCalledWith(2, "get_workspace_revision_summary", { p_token: token });
  });

  it("새 판 함수의 확인 대기 건수와 아직 못 받은 자료 이름을 읽고, 이상한 값은 버린다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{
          job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2,
          due_date: null, tasks_total: 4, tasks_done: 2, has_open_revision: true, worker_name: null,
          pending_requests: 2, intake_pending: ["참고 이미지", "", 3, "  "],
        }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.pending).toBe(2);
    expect(summary?.intakePending).toEqual(["참고 이미지"]);
  });

  it("새 판 함수의 진행 상태·완료 시각·요청 목록을 읽고, 모르는 상태·이상한 값은 버린다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{
          job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2,
          due_date: null, tasks_total: 4, tasks_done: 4, has_open_revision: true, worker_name: null,
          pending_requests: 0, intake_pending: [],
          job_status: "completed", completed_at: "2026-11-03T05:00:00.000Z",
          requests: [
            { status: "done", sequence: 1, submittedAt: "2026-11-02T05:00:00.000Z", body: "사진을 밝게" },
            { status: "pending", body: "문구 수정" },
            { status: "void", body: "모르는 상태" },
            { status: "extra", body: "" },
            { status: "rejected", body: 3 },
            "문자열",
          ],
        }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.jobStatus).toBe("completed");
    expect(summary?.completedAt).toBe("2026-11-03T05:00:00.000Z");
    expect(summary?.requests).toEqual([
      { status: "done", sequence: 1, submittedAt: "2026-11-02T05:00:00.000Z", body: "사진을 밝게" },
      { status: "pending", body: "문구 수정" },
    ]);
  });

  it("이전 판 함수(상태 열 없음)면 진행 중으로 보고 요청 목록은 비워 둔다", async () => {
    const { client } = clientWith({
      get_workspace_revision_view: {
        data: [{
          job_key: "job_1", title: "랜딩", package_name: "기본", included: 3, used: 1, remaining: 2,
          due_date: null, tasks_total: 4, tasks_done: 2, has_open_revision: true, worker_name: null,
        }],
        error: null,
      },
    });
    const summary = await getHostedPublicRevisionSummary(client, token);
    expect(summary?.jobStatus).toBeUndefined();
    expect(summary?.requests).toBeUndefined();
  });

  it("꺼진 링크는 null", async () => {
    const { client } = clientWith({ get_workspace_revision_view: { data: [], error: null } });
    await expect(getHostedPublicRevisionSummary(client, token)).resolves.toBeNull();
  });
});
