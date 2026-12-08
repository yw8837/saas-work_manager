-- 고객 링크에서 착수 전 질문에 바로 답하는 공개 함수 submit_workspace_brief_answers를 더한다. 2026-12-08
-- 설계 docs/superpowers/specs/2026-12-07-link-brief-questions-design.md 2단계(답 받기). 1단계(보여 주기)는 20261207120000.
--
-- 함수: submit_workspace_brief_answers(p_token text, p_answers jsonb, p_idempotency_key uuid)
--   returns table(answered integer, submitted_at timestamptz)
--   p_answers = [{"question": "<고객 화면에 보인 질문 글>", "answer": "<답>"}], 1~5개.
-- 다듬기 규칙(앱 src/lib/domain/engine.ts와 같다. 같은 입력 표 supabase/tests/brief_text_cases.json으로 양쪽을 시험한다):
--   - 질문 글: 1단계 brief_pending이 고객 화면에 보낸 글은 left(btrim(question), 80)이다(보통 공백만 빼고 80자, 80째가 공백이면 끝에 공백이 남음).
--     맞춰 볼 때는 ilgam_private.brief_question_key = btrim(left(btrim(글), 80))을 일감 질문과 보낸 글 양쪽에 똑같이 쓴다.
--   - 답 글: ilgam_private.brief_answer_text = 글 방향 제어 문자(U+202A~U+202E, U+2066~U+2069)를 지우고, 앞뒤의 보이지 않는 글자
--     (탭·줄바꿈·공백류·NBSP·전각 공백·폭 없는 공백·한글 채움 문자 등)를 뺀다. 빈 글이 되면(보이는 글자가 없으면) 거절한다.
--   - 글자 수는 char_length(코드포인트)다. 앱도 코드포인트로 센다.
-- 질문 찾기: 질문 id는 고객에게 내보내지 않으므로 질문 글로 찾는다. 그 일감 briefQuestions 가운데 아직 답을 받지 않은
--   (answeredAt이 없거나 빈 글·null) 항목에서, brief_question_key(질문 글)가 brief_question_key(보낸 글)와 같은 첫 항목.
--   객체가 아니거나 질문이 글이 아니거나 빈 글인 항목은 보지 않는다(brief_pending과 같음).
--   보낸 순서대로 하나씩 적으므로, 같은 글을 두 번 보내면 두 번째는 같은 글의 다음 미답 질문이 없으면 건너뛴다.
-- 적는 것: 찾은 질문 객체에 customerAnswer(다듬은 답), customerAnsweredAt, answeredAt(같은 시각, 앱의 toISOString 모양).
--   id·question·note 등 다른 칸은 건드리지 않는다. 못 찾은 질문·이미 답 받은 질문은 조용히 건너뛰고 실제로 적은 개수를 돌려준다
--   (모두 못 찾으면 0, 오류 아님). 제작자가 '답 받음'을 풀면(answeredAt만 지움) 다시 답할 수 있고, 새 답이 덮어쓴다.
-- 검사 순서(수정 요청 submit_workspace_revision_request와 같은 순서에 잠금 없는 사전 검사 하나를 더했다):
--   1) 입력 모양: 토큰 모양(43~128자, 영문·숫자·_-), 중복 방지 키 있음, p_answers가 1~5개 배열, 항목마다 객체·질문 글(200자까지)·
--      답 글(다듬은 뒤 1~500자). 어기면 22023 invalid_brief_answers.
--   2) 켜진 포털(토큰 해시).
--   2-1) 잠금 없는 사전 검사: 이 포털에 3초 안의 제출 기록이 있고 같은 중복 방지 키 기록은 없으면 문서를 잠그기 전에 P0001 rate_limited.
--        빠른 연속 제출이 작업자 문서 잠금을 잡고 늘어서지 않게 한다. 같은 키 재전송은 통과해 6)에서 처음 결과를 받는다.
--   3) 작업 문서 잠금(for update) → 4) 포털 다시 잠금 → 5) 일감: 같은 토큰·진행 중(active, 상태 값이 없으면 어긴 것으로 본다)·링크 켜짐.
--      2~5를 어기면 22023 invalid_revision_link(수정 요청과 같은 오류 이름).
--   6) 같은 중복 방지 키가 이 포털에 있으면 처음 결과(적은 개수·시각)를 그대로 돌려준다. 질문 묶음이 다르면 23505 idempotency_conflict
--      (요청 해시는 질문 글로만 만든다. 같은 질문에 답만 바꿔 보내면 충돌이 아니라 처음 결과를 돌려주고 다시 적지 않는다).
--   7) 횟수 제한: 앞 제출 뒤 3초, 지난 1시간 20번, 서울 날짜 하루 100번(수정 요청과 같은 값). 넘으면 P0001 rate_limited.
--      하루 횟수는 그날 서울 0시~다음 0시의 submitted_at 범위로 세서 (portal_id, submitted_at) 인덱스를 쓴다.
--   8) 적기. 하나 이상 적었으면 일감 updatedAt·문서 document_version(+1)·updated_at을 수정 요청처럼 올린다. 0개면 문서를 건드리지 않는다.
-- 남용 방지를 따로 센다: 포털의 수정 요청 카운터(last_submission_at·hourly_count·daily_count)는 읽지도 쓰지도 않는다
--   (수정 요청 한도를 깎아 먹지 않게). 대신 새 기록 테이블 workspace_brief_answer_submissions의 행으로 센다(0개를 적은 제출도 한 번).
--   문서 잠금이 같은 작업자의 제출을 한 줄로 세우므로 세고 넣는 사이에 끼어드는 제출은 없다.
--   원장 테이블 workspace_revision_requests에는 넣지 않는다(새 요청 푸시 알림 트리거가 걸려 있다).
--   기록 테이블에는 답 글을 두지 않는다(답은 작업 문서에만 있다). 요청 해시(질문 글로만 만들고 답 글은 넣지 않는다)·적은 개수·문서 버전·시각만 둔다.
--   포털을 지우면(일감 삭제 정리 트리거, 계정 삭제 → profiles → 포털) 기록도 함께 지워진다(포털 복합 외래키 on delete cascade).
--   profiles를 직접 가리키는 외래키는 두지 않는다(계정 삭제 때 두 갈래 연쇄 삭제가 서로 잠금을 기다리지 않게 한 갈래로만 지운다).
--   30일 지난 기록은 workspace_save_requests와 같은 방식(넣을 때마다 문장 단위 트리거가 한 번에 1만 줄까지)으로 지운다.
-- 배포 순서: DB(이 migration) 먼저, 앱 나중.
--   - 옛 앱은 이 함수를 부르지 않는다. 고객 링크는 지금처럼 '평소 대화창으로 답해 주세요' 목록만 보인다.
--     고객이 새 앱에서 답해 문서 질문 객체에 새 칸(customerAnswer·customerAnsweredAt)이 생겨도, 옛 앱은 질문 객체를 펼쳐 복사하므로
--     지우지 않는다. 옛 앱 제작자 화면에는 답 글이 안 보이고 '답 받음' 표시만 보인다.
--   - 앱이 먼저 나가 이 함수가 없으면, 새 앱은 '지원 안 함'으로 알아채 입력 칸 대신 지금 문구로 되돌아간다.
-- 이미 있는 함수·테이블은 바꾸지 않는다. get_workspace_revision_view도 그대로다
--   (답한 질문은 answeredAt이 생겨 brief_pending에서 저절로 빠지고, 고객 답은 그 함수가 내보내지 않는다).

-- 다듬기 함수는 이 migration의 공개 함수 안에서만 쓴다. 익명·로그인 사용자에게 실행 권한을 주지 않는다.
create function ilgam_private.brief_answer_text(p_answer text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select btrim(
    translate(p_answer, E'‪‫‬‭‮⁦⁧⁨⁩', ''),
    E'\t\n\u000B\f\r \u0085 ­͏ᅟᅠ ᠎           ​‌‍    ⁠⁡⁢⁣⁤　ㅤ﻿ﾠ'
  );
$$;

create function ilgam_private.brief_question_key(p_question text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select btrim(left(btrim(p_question), 80));
$$;

revoke all on function ilgam_private.brief_answer_text(text) from public, anon, authenticated;
revoke all on function ilgam_private.brief_question_key(text) from public, anon, authenticated;

create table public.workspace_brief_answer_submissions (
  id uuid primary key default gen_random_uuid(),
  portal_id uuid not null,
  owner_id uuid not null,
  job_key text not null check (char_length(job_key) between 1 and 120),
  idempotency_key uuid not null,
  request_hash text not null check (char_length(request_hash) = 64),
  answered_count integer not null check (answered_count between 0 and 5),
  document_version bigint not null check (document_version >= 1),
  submitted_at timestamptz not null default now(),
  unique (portal_id, idempotency_key),
  foreign key (portal_id, owner_id)
    references public.workspace_revision_portals(id, owner_id) on delete cascade
);

create index workspace_brief_answer_submissions_portal_time_idx
  on public.workspace_brief_answer_submissions(portal_id, submitted_at desc);
-- 30일 정리용(workspace_save_requests_created_at_idx와 같은 쓰임).
create index workspace_brief_answer_submissions_submitted_at_idx
  on public.workspace_brief_answer_submissions(submitted_at);

-- 서버 함수만 쓰는 기록이라 workspace_save_requests처럼 RLS만 켜고 익명·로그인 사용자에게는 아무 권한도 주지 않는다.
alter table public.workspace_brief_answer_submissions enable row level security;
revoke all on table public.workspace_brief_answer_submissions from anon, authenticated;

-- 202608160004_workspace_save_receipt_retention의 cleanup_workspace_save_requests와 같은 방식이다.
-- 중복 방지·횟수 제한에만 쓰는 기록이라 30일보다 오래 둘 까닭이 없다. 넣을 때마다 한 번에 1만 줄까지 지운다.
create function public.cleanup_workspace_brief_answer_submissions(
  p_before timestamptz default (clock_timestamp() - interval '30 days'),
  p_batch_size integer default 10000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_before is null
    or p_before > clock_timestamp() - interval '30 days' then
    raise exception using errcode = '22023', message = 'receipt_retention_minimum_30_days';
  end if;

  if p_batch_size is null or p_batch_size not between 1 and 10000 then
    raise exception using errcode = '22023', message = 'invalid_cleanup_batch_size';
  end if;

  with expired as (
    select submission.id
    from public.workspace_brief_answer_submissions as submission
    where submission.submitted_at < p_before
    order by submission.submitted_at
    limit p_batch_size
    for update skip locked
  ), deleted as (
    delete from public.workspace_brief_answer_submissions as submission
    using expired
    where submission.id = expired.id
    returning 1
  )
  select count(*)::integer into v_deleted from deleted;

  return v_deleted;
end;
$$;

revoke all on function public.cleanup_workspace_brief_answer_submissions(timestamptz, integer) from public;
revoke all on function public.cleanup_workspace_brief_answer_submissions(timestamptz, integer) from anon, authenticated;
grant execute on function public.cleanup_workspace_brief_answer_submissions(timestamptz, integer) to service_role;

create function public.cleanup_workspace_brief_answer_submissions_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.cleanup_workspace_brief_answer_submissions();
  return null;
end;
$$;

revoke all on function public.cleanup_workspace_brief_answer_submissions_after_insert() from public;
revoke all on function public.cleanup_workspace_brief_answer_submissions_after_insert() from anon, authenticated;

create trigger workspace_brief_answer_submissions_cleanup_expired
after insert on public.workspace_brief_answer_submissions
for each statement
execute function public.cleanup_workspace_brief_answer_submissions_after_insert();

create function public.submit_workspace_brief_answers(
  p_token text,
  p_answers jsonb,
  p_idempotency_key uuid
)
returns table(
  answered integer,
  submitted_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_portal public.workspace_revision_portals%rowtype;
  v_existing public.workspace_brief_answer_submissions%rowtype;
  v_document public.workspace_documents%rowtype;
  v_hash text;
  v_request_hash text;
  v_now timestamptz := clock_timestamp();
  v_now_iso text;
  v_job jsonb;
  v_job_index integer;
  v_questions jsonb;
  v_entry jsonb;
  v_question text;
  v_answer text;
  v_target integer;
  v_answered integer := 0;
  v_state jsonb;
  v_version bigint;
  v_day_start timestamptz;
begin
  if coalesce(char_length(p_token), 0) not between 43 and 128
    or p_token !~ '^[A-Za-z0-9_-]+$'
    or p_idempotency_key is null
    or p_answers is null
    or jsonb_typeof(p_answers) <> 'array' then
    raise exception using errcode = '22023', message = 'invalid_brief_answers';
  end if;
  -- 배열인 것을 확인한 뒤에만 길이·항목을 본다(배열이 아니면 아래 함수가 오류를 낸다).
  -- 답은 다듬은 뒤(글 방향 제어 문자 삭제·앞뒤 보이지 않는 글자 제거) 1~500자. 보이는 글자가 없으면 0자라 거절된다.
  if jsonb_array_length(p_answers) not between 1 and 5
    or exists (
      select 1
      from jsonb_array_elements(p_answers) as entries(entry)
      where jsonb_typeof(entry) <> 'object'
        or jsonb_typeof(entry -> 'question') is distinct from 'string'
        or jsonb_typeof(entry -> 'answer') is distinct from 'string'
        or char_length(entry ->> 'question') > 200
        or char_length(ilgam_private.brief_answer_text(entry ->> 'answer')) not between 1 and 500
    ) then
    raise exception using errcode = '22023', message = 'invalid_brief_answers';
  end if;

  v_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');
  -- 질문 글만 보낸 순서대로 묶어 해시한다. 답 글은 해시에 넣지 않는다(답을 지운 뒤에도 기록 테이블에 답의 흔적이 남지 않게).
  -- 같은 키로 다른 질문 묶음을 보내면 충돌로 알리고, 같은 질문에 답만 바꿔 보내면 처음 결과를 그대로 돌려준다(다시 적지 않음).
  select encode(extensions.digest(
    jsonb_agg(ilgam_private.brief_question_key(entry ->> 'question') order by position)::text,
    'sha256'
  ), 'hex')
  into v_request_hash
  from jsonb_array_elements(p_answers) with ordinality as entries(entry, position);

  select portal.* into v_portal
  from public.workspace_revision_portals as portal
  where portal.token_hash = v_hash and portal.enabled;
  if not found then
    raise exception using errcode = '22023', message = 'invalid_revision_link';
  end if;

  -- 잠금 없는 사전 검사: 3초 안에 이 링크로 다른 제출이 있었으면 작업자 문서를 잠그기 전에 거절한다.
  -- 같은 중복 방지 키의 기록이 있으면(재전송) 통과시켜 아래에서 처음 결과를 돌려준다. 잠근 뒤에도 같은 검사를 다시 한다.
  if exists (
    select 1 from public.workspace_brief_answer_submissions as submission
    where submission.portal_id = v_portal.id
      and submission.submitted_at > v_now - interval '3 seconds'
  ) and not exists (
    select 1 from public.workspace_brief_answer_submissions as submission
    where submission.portal_id = v_portal.id
      and submission.idempotency_key = p_idempotency_key
  ) then
    raise exception using errcode = 'P0001', message = 'rate_limited';
  end if;

  -- 수정 요청과 같은 잠금 순서(문서 → 포털). 토큰을 바꾼 뒤에는 처음 결과도 돌려주지 않게 문서의 토큰을 먼저 확인한다.
  select document.* into v_document
  from public.workspace_documents as document
  where document.owner_id = v_portal.owner_id
  for update;
  if not found then
    raise exception using errcode = '22023', message = 'invalid_revision_link';
  end if;

  select portal.* into v_portal
  from public.workspace_revision_portals as portal
  where portal.token_hash = v_hash and portal.enabled
    and portal.owner_id = v_document.owner_id
  for update;
  if not found then
    raise exception using errcode = '22023', message = 'invalid_revision_link';
  end if;

  select (ordinality - 1)::integer, job into v_job_index, v_job
  from jsonb_array_elements(v_document.state -> 'jobs') with ordinality as entries(job, ordinality)
  where job ->> 'id' = v_portal.job_key
  limit 1;
  -- 상태 값이 없는(null) 일감도 어긴 것으로 본다(<>는 null이면 참이 아니라서 is distinct from을 쓴다).
  -- 토큰은 문서 검사(validate_workspace_state)가 모든 일감에 요구하므로 그대로 둔다.
  if v_job is null
    or v_job ->> 'revisionPortalToken' <> p_token
    or v_job ->> 'status' is distinct from 'active'
    or not coalesce((v_job ->> 'revisionPortalEnabled')::boolean, false) then
    raise exception using errcode = '22023', message = 'invalid_revision_link';
  end if;

  select submission.* into v_existing
  from public.workspace_brief_answer_submissions as submission
  where submission.portal_id = v_portal.id
    and submission.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.request_hash <> v_request_hash then
      raise exception using errcode = '23505', message = 'idempotency_conflict';
    end if;
    return query select v_existing.answered_count, v_existing.submitted_at;
    return;
  end if;

  -- 수정 요청과 같은 값으로, 답 제출만 따로 센다.
  if exists (
    select 1 from public.workspace_brief_answer_submissions as submission
    where submission.portal_id = v_portal.id
      and submission.submitted_at > v_now - interval '3 seconds'
  ) then
    raise exception using errcode = 'P0001', message = 'rate_limited';
  end if;
  -- 하루 횟수: 오늘 서울 0시부터 다음 0시 전까지의 범위로 센다((portal_id, submitted_at) 인덱스 범위 검색).
  v_day_start := ((v_now at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul';
  if (
    select count(*) from public.workspace_brief_answer_submissions as submission
    where submission.portal_id = v_portal.id
      and submission.submitted_at > v_now - interval '1 hour'
  ) >= 20
    or (
      select count(*) from public.workspace_brief_answer_submissions as submission
      where submission.portal_id = v_portal.id
        and submission.submitted_at >= v_day_start
        and submission.submitted_at < v_day_start + interval '1 day'
    ) >= 100 then
    raise exception using errcode = 'P0001', message = 'rate_limited';
  end if;

  v_now_iso := to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_questions := case when jsonb_typeof(v_job -> 'briefQuestions') = 'array' then v_job -> 'briefQuestions' else '[]'::jsonb end;

  for v_entry in
    select entry from jsonb_array_elements(p_answers) with ordinality as entries(entry, position) order by position
  loop
    v_question := ilgam_private.brief_question_key(v_entry ->> 'question');
    v_answer := ilgam_private.brief_answer_text(v_entry ->> 'answer');
    v_target := null;
    if v_question <> '' then
      select (position - 1)::integer into v_target
      from jsonb_array_elements(v_questions) with ordinality as entries(item, position)
      where jsonb_typeof(item) = 'object'
        and jsonb_typeof(item -> 'question') = 'string'
        and btrim(item ->> 'question') <> ''
        and coalesce(item ->> 'answeredAt', '') = ''
        and ilgam_private.brief_question_key(item ->> 'question') = v_question
      order by position
      limit 1;
    end if;
    if v_target is not null then
      v_questions := jsonb_set(
        v_questions,
        array[v_target::text],
        (v_questions -> v_target) || jsonb_build_object(
          'customerAnswer', v_answer,
          'customerAnsweredAt', v_now_iso,
          'answeredAt', v_now_iso
        ),
        false
      );
      v_answered := v_answered + 1;
    end if;
  end loop;

  v_version := v_document.document_version;
  if v_answered > 0 then
    v_job := jsonb_set(v_job, '{briefQuestions}', v_questions, false);
    v_job := jsonb_set(v_job, '{updatedAt}', to_jsonb(v_now_iso), true);
    v_state := jsonb_set(v_document.state, array['jobs', v_job_index::text], v_job, false);
    perform public.validate_workspace_state(v_state);
    v_version := v_document.document_version + 1;

    update public.workspace_documents as document
    set state = v_state, document_version = v_version, updated_at = v_now
    where document.owner_id = v_portal.owner_id;
  end if;

  insert into public.workspace_brief_answer_submissions (
    portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at
  ) values (
    v_portal.id, v_portal.owner_id, v_portal.job_key, p_idempotency_key, v_request_hash, v_answered, v_version, v_now
  );

  return query select v_answered, v_now;
end;
$$;

revoke all on function public.submit_workspace_brief_answers(text, jsonb, uuid) from public;
grant execute on function public.submit_workspace_brief_answers(text, jsonb, uuid) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
