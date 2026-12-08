-- 고객 링크에서 착수 전 질문에 바로 답하기(submit_workspace_brief_answers, migration 20261208120000)를 확인한다.
-- 1) 정상 답: 그 질문 객체에 customerAnswer·customerAnsweredAt·answeredAt(같은 시각)이 적히고, note·다른 질문·다른 일감은 그대로다.
-- 2) 답한 질문은 get_workspace_revision_view의 brief_pending에서 빠진다.
-- 3) 없는 질문·이미 답 받은 질문은 조용히 건너뛰고 실제로 적은 개수를 돌려준다(전부 못 찾으면 0, 문서는 그대로).
-- 4) 입력 모양이 틀리면(배열 아님·빈 배열·5개 초과·빈 답·500자 초과·글이 아닌 답·키 없음) invalid_brief_answers.
-- 5) 꺼진 링크·없는 토큰·끝난 일감은 invalid_revision_link.
-- 6) 같은 중복 방지 키는 한 번만 적고 처음 결과를 돌려준다. 질문 묶음이 다르면 idempotency_conflict, 답만 다르면 처음 결과(해시는 질문 글로만).
-- 7) 횟수 제한(3초 간격·시간당 20·하루 100)은 답 제출만 따로 세고, 수정 요청 카운터(포털)는 쓰지도 읽지도 않는다.
-- 8) 원장 테이블(workspace_revision_requests) 행 수는 바뀌지 않는다(푸시 알림 트리거가 걸려 있다).
-- 9) 제작자가 '답 받음'을 풀면 다시 답할 수 있고 새 답이 덮어쓴다. 일감을 지우면 답 제출 기록도 함께 지워진다.
-- 10) 권한: 익명·로그인 사용자·서버는 함수만 실행, 기록 테이블은 익명·로그인 사용자가 못 읽는다.
-- 11) 2026-12-08 리뷰 반영: (a) 기록 테이블은 profiles를 직접 가리키지 않고 계정 삭제 때 포털 연쇄로 지워진다
--     (b) 보이는 글자가 없는 답 거절·글 방향 제어 문자 삭제 (c) 하루 횟수는 서울 0시 경계 범위, 30일 지난 기록 정리
--     (d) 상태 값이 없는 일감도 거절 (e) 문서 잠금 전 잠금 없는 간격 검사(같은 키 재전송은 통과).
-- 가짜 사용자·가짜 문서만 쓰고, 끝에서 예외로 모두 되돌린다.
do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_owner_nodoc uuid := gen_random_uuid();
  token_nostatus text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_nodoc text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  v_nodoc_portal uuid;
  v_nodoc_key uuid := gen_random_uuid();
  v_brief_portal uuid;
  v_day_start timestamptz;
  token_brief text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_other text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_off text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_flag_off text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_done text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_rate text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_busy text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  v_questions jsonb;
  v_other_before jsonb;
  v_job jsonb;
  v_question jsonb;
  v_version bigint;
  v_ledger_before bigint;
  v_count bigint;
  v_rate_portal uuid;
  v_busy_portal public.workspace_revision_portals%rowtype;
  v_key uuid := gen_random_uuid();
  receipt record;
  replay record;
  view_row record;
  v_invalid jsonb;
  c_iso constant text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$';
begin
  begin
    v_questions := jsonb_build_array(
      jsonb_build_object('id', 'q1', 'question', '하고 싶은 일은?', 'note', '작업자 메모'),
      -- 작업자가 이미 '답 받음'으로 체크한 질문.
      jsonb_build_object('id', 'q2', 'question', '참고 예시는?', 'answeredAt', '2026-12-01T00:00:00.000Z'),
      jsonb_build_object('id', 'q3', 'question', '꼭 넣을 것은?'),
      -- 고객 화면에는 앞뒤 공백을 빼고 80자로 잘린 글이 보인다. 그 글로 찾는다.
      jsonb_build_object('id', 'q4', 'question', '  ' || repeat('가', 90) || '  '),
      jsonb_build_object('id', 'q5', 'question', '다섯째'),
      jsonb_build_object('id', 'q6', 'question', '여섯째')
    );

    insert into auth.users (id, raw_user_meta_data) values (v_owner, '{}'::jsonb);
    insert into public.workspace_documents(owner_id, state) values (v_owner, jsonb_build_object(
      'version', 2, 'packages', '[]'::jsonb, 'options', '[]'::jsonb, 'settings', '{}'::jsonb,
      'jobs', jsonb_build_array(
        jsonb_build_object(
          'id', 'job-brief', 'title', '질문 일감', 'revisionPortalToken', token_brief, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 2, 'updatedAt', '2026-12-01T00:00:00.000Z',
          'revisions', '[]'::jsonb, 'briefQuestions', v_questions
        ),
        -- 같은 질문 글을 가진 다른 일감: 답이 여기로 새면 안 된다.
        jsonb_build_object(
          'id', 'job-other', 'title', '다른 일감', 'revisionPortalToken', token_other, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'revisions', '[]'::jsonb,
          'briefQuestions', jsonb_build_array(jsonb_build_object('id', 'o1', 'question', '하고 싶은 일은?'))
        ),
        jsonb_build_object(
          'id', 'job-off', 'title', '끈 일감', 'revisionPortalToken', token_off, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'briefQuestions', v_questions
        ),
        jsonb_build_object(
          'id', 'job-flag-off', 'title', '링크 끈 일감', 'revisionPortalToken', token_flag_off, 'status', 'active',
          'revisionPortalEnabled', false, 'revisionLimit', 1, 'briefQuestions', v_questions
        ),
        -- 끝난 일감: 포털이 켜져 있어도 답을 받지 않는다.
        jsonb_build_object(
          'id', 'job-done', 'title', '완료 일감', 'revisionPortalToken', token_done, 'status', 'completed',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'completedAt', '2026-12-05T05:00:00.000Z', 'briefQuestions', v_questions
        ),
        jsonb_build_object(
          'id', 'job-rate', 'title', '횟수 일감', 'revisionPortalToken', token_rate, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'revisions', '[]'::jsonb, 'briefQuestions', v_questions
        ),
        -- 수정 요청 한도를 다 쓴 포털: 답 제출은 따로 세므로 막히지 않는다.
        jsonb_build_object(
          'id', 'job-busy', 'title', '수정 요청 많은 일감', 'revisionPortalToken', token_busy, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'revisions', '[]'::jsonb, 'briefQuestions', v_questions
        ),
        -- (d) 상태 값이 없는 일감: 포털이 켜져 있어도 답을 받지 않는다(토큰은 문서 검사 validate_workspace_state가 늘 요구한다).
        jsonb_build_object(
          'id', 'job-nostatus', 'title', '상태 없는 일감', 'revisionPortalToken', token_nostatus,
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'briefQuestions', v_questions
        )
      )
    ));
    insert into public.workspace_revision_portals(owner_id, job_key, token_hash, enabled) values
      (v_owner, 'job-brief', encode(extensions.digest(token_brief, 'sha256'), 'hex'), true),
      (v_owner, 'job-other', encode(extensions.digest(token_other, 'sha256'), 'hex'), true),
      (v_owner, 'job-off', encode(extensions.digest(token_off, 'sha256'), 'hex'), false),
      (v_owner, 'job-flag-off', encode(extensions.digest(token_flag_off, 'sha256'), 'hex'), true),
      (v_owner, 'job-done', encode(extensions.digest(token_done, 'sha256'), 'hex'), true),
      (v_owner, 'job-rate', encode(extensions.digest(token_rate, 'sha256'), 'hex'), true),
      (v_owner, 'job-nostatus', encode(extensions.digest(token_nostatus, 'sha256'), 'hex'), true);
    insert into public.workspace_revision_portals(
      owner_id, job_key, token_hash, enabled, last_submission_at, hourly_window_started_at, hourly_count, daily_window_date, daily_count
    ) values (
      v_owner, 'job-busy', encode(extensions.digest(token_busy, 'sha256'), 'hex'), true,
      clock_timestamp(), clock_timestamp(), 20, (clock_timestamp() at time zone 'Asia/Seoul')::date, 100
    );

    select count(*) into v_ledger_before from public.workspace_revision_requests;
    select job into v_other_before
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-other';
    select document.document_version into v_version from public.workspace_documents as document where document.owner_id = v_owner;

    -- 1) 정상 답: 두 질문에 적힌다. 답은 앞뒤 공백을 빼고, 500자 딱 맞는 답도 받는다.
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '하고 싶은 일은?', 'answer', '  예약 받기  '),
      jsonb_build_object('question', repeat('가', 80), 'answer', repeat('나', 500))
    ), v_key);
    if receipt.answered is distinct from 2 or receipt.submitted_at is null then
      raise exception 'answer_count_mismatch: %', to_jsonb(receipt);
    end if;

    select job into v_job
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-brief';
    v_question := v_job #> '{briefQuestions,0}';
    if v_question ->> 'customerAnswer' is distinct from '예약 받기'
      or coalesce(v_question ->> 'customerAnsweredAt', '') !~ c_iso
      or v_question ->> 'answeredAt' is distinct from v_question ->> 'customerAnsweredAt'
      or v_question ->> 'note' is distinct from '작업자 메모'
      or v_question ->> 'id' is distinct from 'q1'
      or v_question ->> 'question' is distinct from '하고 싶은 일은?' then
      raise exception 'answer_fields_mismatch: %', v_question;
    end if;
    if v_job #>> '{briefQuestions,3,customerAnswer}' is distinct from repeat('나', 500)
      or v_job #>> '{briefQuestions,3,question}' is distinct from '  ' || repeat('가', 90) || '  ' then
      raise exception 'long_question_answer_mismatch: %', v_job -> 'briefQuestions' -> 3;
    end if;
    -- 다른 질문(이미 답 받은 질문 포함)은 그대로다.
    if v_job #> '{briefQuestions,1}' <> v_questions -> 1
      or v_job #> '{briefQuestions,2}' <> v_questions -> 2
      or v_job #> '{briefQuestions,4}' <> v_questions -> 4
      or v_job #> '{briefQuestions,5}' <> v_questions -> 5 then
      raise exception 'other_questions_changed: %', v_job -> 'briefQuestions';
    end if;
    -- 일감 갱신 시각·문서 버전이 수정 요청처럼 올라간다.
    if v_job ->> 'updatedAt' is distinct from v_question ->> 'customerAnsweredAt' then
      raise exception 'job_updated_at_mismatch: %', v_job ->> 'updatedAt';
    end if;
    if (select document.document_version from public.workspace_documents as document where document.owner_id = v_owner) <> v_version + 1 then
      raise exception 'document_version_not_bumped';
    end if;
    v_version := v_version + 1;
    -- 같은 질문 글을 가진 다른 일감은 바뀌지 않는다.
    if (select job from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
        where document.owner_id = v_owner and job ->> 'id' = 'job-other') <> v_other_before then
      raise exception 'other_job_changed';
    end if;

    -- 2) 답한 질문은 고객 링크의 남은 질문에서 빠진다(q2는 원래 답 받음).
    select * into view_row from public.get_workspace_revision_view(token_brief);
    if view_row.brief_pending is distinct from array['꼭 넣을 것은?', '다섯째', '여섯째']::text[] then
      raise exception 'brief_pending_after_answer_mismatch: %', view_row.brief_pending;
    end if;
    -- 고객 답은 고객 링크 조회 어떤 열에도 실려 나가지 않는다.
    if strpos(to_jsonb(view_row)::text, '예약 받기') > 0 then
      raise exception 'customer_answer_leaked_in_view';
    end if;

    -- 3) 없는 질문·이미 답 받은 질문(작업자 체크 q2, 방금 답한 q1)은 건너뛰고 0을 돌려준다. 문서는 그대로다.
    update public.workspace_brief_answer_submissions set submitted_at = submitted_at - interval '10 minutes' where owner_id = v_owner;
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '없는 질문', 'answer', '답'),
      jsonb_build_object('question', '참고 예시는?', 'answer', '덮어쓰면 안 됨'),
      jsonb_build_object('question', '하고 싶은 일은?', 'answer', '두 번째 답')
    ), gen_random_uuid());
    if receipt.answered is distinct from 0 then raise exception 'skip_count_mismatch: %', receipt.answered; end if;
    if (select document.document_version from public.workspace_documents as document where document.owner_id = v_owner) <> v_version then
      raise exception 'document_changed_without_answers';
    end if;
    select job into v_job
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-brief';
    if v_job #> '{briefQuestions,1}' <> v_questions -> 1 or v_job #>> '{briefQuestions,0,customerAnswer}' <> '예약 받기' then
      raise exception 'skipped_question_changed: %', v_job -> 'briefQuestions';
    end if;

    -- 3-1) 섞여 있으면 찾은 것만 적는다.
    update public.workspace_brief_answer_submissions set submitted_at = submitted_at - interval '10 minutes' where owner_id = v_owner;
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '없는 질문', 'answer', '답'),
      jsonb_build_object('question', ' 꼭 넣을 것은? ', 'answer', '로고')
    ), gen_random_uuid());
    if receipt.answered is distinct from 1 then raise exception 'partial_count_mismatch: %', receipt.answered; end if;
    v_version := v_version + 1;

    -- 4) 입력 모양이 틀리면 거절한다. 문서는 그대로다.
    foreach v_invalid in array array[
      '{"question": "다섯째", "answer": "배열 아님"}'::jsonb,
      '[]'::jsonb,
      (select jsonb_agg(jsonb_build_object('question', '다섯째', 'answer', '답 ' || n)) from generate_series(1, 6) as n),
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '   ')),
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', repeat('다', 501))),
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', 7)),
      jsonb_build_array(jsonb_build_object('question', 7, 'answer', '답')),
      jsonb_build_array(jsonb_build_object('answer', '질문 없음')),
      jsonb_build_array(to_jsonb('객체 아님'::text)),
      jsonb_build_array(jsonb_build_object('question', repeat('라', 201), 'answer', '답')),
      -- (b) 보이는 글자가 없는 답: NBSP·전각 공백·폭 없는 공백뿐, 한글 채움 문자뿐, 글 방향 제어 문자뿐.
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', E' 　​')),
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', E'ㅤㅤ')),
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', E'‮⁦')),
      -- 글자 수는 코드포인트: 이모지 501개는 거절한다.
      jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', repeat(E'\U0001F600', 501)))
    ] loop
      begin
        perform * from public.submit_workspace_brief_answers(token_brief, v_invalid, gen_random_uuid());
        raise exception 'invalid_answers_accepted: %', v_invalid;
      exception when others then
        if sqlerrm <> 'invalid_brief_answers' or sqlstate <> '22023' then raise; end if;
      end;
    end loop;
    begin
      perform * from public.submit_workspace_brief_answers(token_brief, null, gen_random_uuid());
      raise exception 'null_answers_accepted';
    exception when others then
      if sqlerrm <> 'invalid_brief_answers' then raise; end if;
    end;
    begin
      perform * from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '답')), null);
      raise exception 'null_key_accepted';
    exception when others then
      if sqlerrm <> 'invalid_brief_answers' then raise; end if;
    end;
    begin
      perform * from public.submit_workspace_brief_answers('짧은토큰', jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '답')), gen_random_uuid());
      raise exception 'bad_token_shape_accepted';
    exception when others then
      if sqlerrm <> 'invalid_brief_answers' then raise; end if;
    end;
    if (select document.document_version from public.workspace_documents as document where document.owner_id = v_owner) <> v_version then
      raise exception 'document_changed_by_invalid_input';
    end if;

    -- 5) 꺼진 링크(포털 끔·일감 링크 표시 끔)·끝난 일감·없는 토큰, (d) 상태 값이 없는 일감은 거절한다.
    foreach v_invalid in array array[
      to_jsonb(token_off), to_jsonb(token_flag_off), to_jsonb(token_done), to_jsonb(repeat('b', 43)),
      to_jsonb(token_nostatus)
    ] loop
      begin
        perform * from public.submit_workspace_brief_answers(v_invalid #>> '{}', jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '답')), gen_random_uuid());
        raise exception 'closed_link_accepted: %', v_invalid;
      exception when others then
        if sqlerrm <> 'invalid_revision_link' then raise; end if;
      end;
    end loop;
    select job into v_job
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-done';
    if v_job -> 'briefQuestions' <> v_questions then raise exception 'completed_job_changed'; end if;

    -- 6) 같은 키로 다시 보내면 처음 결과를 돌려주고 다시 적지 않는다(3초 안이어도 거절하지 않음). 질문 묶음이 다르면 충돌.
    select * into replay from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '하고 싶은 일은?', 'answer', '  예약 받기  '),
      jsonb_build_object('question', repeat('가', 80), 'answer', repeat('나', 500))
    ), v_key);
    if replay.answered is distinct from 2 then raise exception 'idempotent_replay_mismatch: %', to_jsonb(replay); end if;
    if (select document.document_version from public.workspace_documents as document where document.owner_id = v_owner) <> v_version then
      raise exception 'idempotent_replay_wrote_again';
    end if;
    if (select count(*) from public.workspace_brief_answer_submissions as submission where submission.idempotency_key = v_key) <> 1 then
      raise exception 'idempotent_replay_recorded_again';
    end if;
    -- 같은 키·같은 질문 묶음에 답만 바꿔 보내면 충돌이 아니라 처음 결과를 돌려주고 다시 적지 않는다(해시에 답 글이 없다).
    select * into replay from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '하고 싶은 일은?', 'answer', '바꿔 보낸 답'),
      jsonb_build_object('question', repeat('가', 80), 'answer', '둘째도 바꿈')
    ), v_key);
    if replay.answered is distinct from 2 then raise exception 'answer_only_replay_mismatch: %', to_jsonb(replay); end if;
    if (select document.document_version from public.workspace_documents as document where document.owner_id = v_owner) <> v_version then
      raise exception 'answer_only_replay_wrote_again';
    end if;
    if exists (
      select 1 from public.workspace_documents as document
      where document.owner_id = v_owner and document.state::text like '%바꿔 보낸 답%'
    ) then
      raise exception 'answer_only_replay_overwrote';
    end if;
    -- 기록의 해시는 질문 글로만 만든 값과 같다(답 글이 들어가지 않는다).
    if (select submission.request_hash from public.workspace_brief_answer_submissions as submission where submission.idempotency_key = v_key)
      is distinct from encode(extensions.digest(jsonb_build_array('하고 싶은 일은?', repeat('가', 80))::text, 'sha256'), 'hex') then
      raise exception 'request_hash_not_question_only';
    end if;
    -- 같은 키로 다른 질문 묶음을 보내면 충돌.
    begin
      perform * from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
        jsonb_build_object('question', '다섯째', 'answer', '다른 답')
      ), v_key);
      raise exception 'idempotency_conflict_not_raised';
    exception when others then
      if sqlerrm <> 'idempotency_conflict' or sqlstate <> '23505' then raise; end if;
    end;

    -- 9) 제작자가 '답 받음'을 풀면(answeredAt만 지움, 고객 답은 남김) 다시 답할 수 있고 새 답이 덮어쓴다.
    update public.workspace_documents as document
    set state = jsonb_set(document.state, '{jobs,0,briefQuestions,0}', (document.state #> '{jobs,0,briefQuestions,0}') - 'answeredAt')
    where document.owner_id = v_owner;
    select document.document_version into v_version from public.workspace_documents as document where document.owner_id = v_owner;
    update public.workspace_brief_answer_submissions set submitted_at = submitted_at - interval '10 minutes' where owner_id = v_owner;
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '하고 싶은 일은?', 'answer', '예약과 소개 둘 다')
    ), gen_random_uuid());
    select job #> '{briefQuestions,0}' into v_question
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-brief';
    if receipt.answered is distinct from 1
      or v_question ->> 'customerAnswer' is distinct from '예약과 소개 둘 다'
      or v_question ->> 'answeredAt' is distinct from v_question ->> 'customerAnsweredAt'
      or v_question ->> 'note' is distinct from '작업자 메모' then
      raise exception 'reanswer_mismatch: %', v_question;
    end if;

    -- 7) 횟수 제한: 3초 안의 두 번째 제출은 거절한다.
    begin
      perform * from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
        jsonb_build_object('question', '다섯째', 'answer', '너무 빠른 답')
      ), gen_random_uuid());
      raise exception 'interval_limit_not_enforced';
    exception when others then
      if sqlerrm <> 'rate_limited' then raise; end if;
    end;

    -- 7-1) 시간당 20번: 지난 1시간에 19번이면 받고, 20번째 뒤에는 거절한다(0개를 적은 제출도 센다).
    select portal.id into v_rate_portal from public.workspace_revision_portals as portal where portal.owner_id = v_owner and portal.job_key = 'job-rate';
    insert into public.workspace_brief_answer_submissions(portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at)
    select v_rate_portal, v_owner, 'job-rate', gen_random_uuid(), repeat('0', 64), 0, 1, clock_timestamp() - interval '30 minutes'
    from generate_series(1, 19);
    select * into receipt from public.submit_workspace_brief_answers(token_rate, jsonb_build_array(
      jsonb_build_object('question', '없는 질문', 'answer', '0개 제출')
    ), gen_random_uuid());
    if receipt.answered is distinct from 0 then raise exception 'rate_19_should_accept'; end if;
    update public.workspace_brief_answer_submissions set submitted_at = submitted_at - interval '5 seconds' where portal_id = v_rate_portal;
    begin
      perform * from public.submit_workspace_brief_answers(token_rate, jsonb_build_array(
        jsonb_build_object('question', '다섯째', 'answer', '21번째')
      ), gen_random_uuid());
      raise exception 'hourly_limit_not_enforced';
    exception when others then
      if sqlerrm <> 'rate_limited' then raise; end if;
    end;
    -- 7-2) 하루 100번(서울 날짜): 오늘 100번이면 거절한다.
    delete from public.workspace_brief_answer_submissions where portal_id = v_rate_portal;
    insert into public.workspace_brief_answer_submissions(portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at)
    select v_rate_portal, v_owner, 'job-rate', gen_random_uuid(), repeat('0', 64), 0, 1,
      ((clock_timestamp() at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul'
    from generate_series(1, 100);
    begin
      perform * from public.submit_workspace_brief_answers(token_rate, jsonb_build_array(
        jsonb_build_object('question', '다섯째', 'answer', '101번째')
      ), gen_random_uuid());
      raise exception 'daily_limit_not_enforced';
    exception when others then
      if sqlerrm <> 'rate_limited' then raise; end if;
    end;

    -- 7-3) 수정 요청 한도를 다 쓴 포털에서도 답은 받고, 포털의 수정 요청 카운터는 바꾸지 않는다.
    select * into receipt from public.submit_workspace_brief_answers(token_busy, jsonb_build_array(
      jsonb_build_object('question', '다섯째', 'answer', '수정 요청과 따로 셈')
    ), gen_random_uuid());
    if receipt.answered is distinct from 1 then raise exception 'busy_portal_should_accept'; end if;
    select portal.* into v_busy_portal from public.workspace_revision_portals as portal where portal.owner_id = v_owner and portal.job_key = 'job-busy';
    if v_busy_portal.hourly_count <> 20 or v_busy_portal.daily_count <> 100 then
      raise exception 'revision_counters_changed: % %', v_busy_portal.hourly_count, v_busy_portal.daily_count;
    end if;
    if exists (
      select 1 from public.workspace_revision_portals as portal
      where portal.owner_id = v_owner and portal.job_key <> 'job-busy'
        and (portal.hourly_count <> 0 or portal.daily_count <> 0 or portal.last_submission_at is not null)
    ) then
      raise exception 'answer_counted_as_revision';
    end if;

    -- 8) 원장 테이블에는 한 줄도 들어가지 않았다.
    select count(*) into v_count from public.workspace_revision_requests;
    if v_count <> v_ledger_before then raise exception 'ledger_changed: % -> %', v_ledger_before, v_count; end if;

    -- 기록 테이블에는 답 글이 없다(해시·개수·시각만).
    if exists (select 1 from public.workspace_brief_answer_submissions as submission where to_jsonb(submission)::text like '%예약%') then
      raise exception 'answer_text_stored_in_submissions';
    end if;

    -- 9-1) 일감을 지우면 그 일감의 답 제출 기록도 지워진다(포털 정리와 함께).
    update public.workspace_documents as document
    set state = jsonb_set(document.state, '{jobs}', (
      select jsonb_agg(job) from jsonb_array_elements(document.state -> 'jobs') as job where job ->> 'id' <> 'job-rate'
    ))
    where document.owner_id = v_owner;
    if exists (select 1 from public.workspace_brief_answer_submissions as submission where submission.portal_id = v_rate_portal) then
      raise exception 'submissions_left_after_job_delete';
    end if;

    -- 11-b) 글 방향 제어 문자는 지우고 앞뒤 보이지 않는 글자(전각 공백 등)를 뺀 답을 적는다.
    select portal.id into v_brief_portal from public.workspace_revision_portals as portal where portal.owner_id = v_owner and portal.job_key = 'job-brief';
    update public.workspace_brief_answer_submissions set submitted_at = submitted_at - interval '10 minutes' where portal_id = v_brief_portal;
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '다섯째', 'answer', E'　‮다섯째 답‬ ')
    ), gen_random_uuid());
    select job #> '{briefQuestions,4}' into v_question
    from public.workspace_documents as document, lateral jsonb_array_elements(document.state -> 'jobs') as job
    where document.owner_id = v_owner and job ->> 'id' = 'job-brief';
    if receipt.answered is distinct from 1 or v_question ->> 'customerAnswer' is distinct from '다섯째 답' then
      raise exception 'bidi_or_blank_not_cleaned: % %', receipt.answered, v_question;
    end if;

    -- 11-e) 잠금 없는 사전 검사는 문서를 잠그기 전에 거절한다: 작업 문서가 없는 계정의 포털이라도 3초 안 제출 기록이 있으면
    --       (문서 단계의 invalid_revision_link가 아니라) rate_limited다. 같은 키 재전송은 사전 검사를 지나 문서 단계까지 간다.
    insert into auth.users (id, raw_user_meta_data) values (v_owner_nodoc, '{}'::jsonb);
    insert into public.workspace_revision_portals(owner_id, job_key, token_hash, enabled)
    values (v_owner_nodoc, 'job-nodoc', encode(extensions.digest(token_nodoc, 'sha256'), 'hex'), true)
    returning id into v_nodoc_portal;
    insert into public.workspace_brief_answer_submissions(portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at)
    values (v_nodoc_portal, v_owner_nodoc, 'job-nodoc', v_nodoc_key, repeat('0', 64), 0, 1, clock_timestamp());
    begin
      perform * from public.submit_workspace_brief_answers(token_nodoc, jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '답')), gen_random_uuid());
      raise exception 'precheck_not_before_document_lock';
    exception when others then
      if sqlerrm <> 'rate_limited' then raise; end if;
    end;
    begin
      perform * from public.submit_workspace_brief_answers(token_nodoc, jsonb_build_array(jsonb_build_object('question', '다섯째', 'answer', '답')), v_nodoc_key);
      raise exception 'same_key_should_pass_precheck';
    exception when others then
      if sqlerrm <> 'invalid_revision_link' then raise; end if;
    end;

    -- 11-c) 하루 100번은 서울 날짜로 센다: 어제(서울 0시 1초 전, 지금이 0시 직후면 2시간 전) 100번은 오늘 횟수에 들지 않는다.
    v_day_start := ((clock_timestamp() at time zone 'Asia/Seoul')::date)::timestamp at time zone 'Asia/Seoul';
    delete from public.workspace_brief_answer_submissions where portal_id = v_brief_portal;
    insert into public.workspace_brief_answer_submissions(portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at)
    select v_brief_portal, v_owner, 'job-brief', gen_random_uuid(), repeat('0', 64), 0, 1,
      least(v_day_start - interval '1 second', clock_timestamp() - interval '2 hours')
    from generate_series(1, 100);
    select * into receipt from public.submit_workspace_brief_answers(token_brief, jsonb_build_array(
      jsonb_build_object('question', '없는 질문', 'answer', '어제 것은 안 셈')
    ), gen_random_uuid());
    if receipt.answered is distinct from 0 then raise exception 'yesterday_counted_as_today'; end if;

    -- 11-c) 30일 지난 기록은 넣을 때마다(문장 단위 트리거) 지우고, 29일 된 기록은 남긴다. 30일보다 짧게 지우라는 호출은 거절한다.
    insert into public.workspace_brief_answer_submissions(portal_id, owner_id, job_key, idempotency_key, request_hash, answered_count, document_version, submitted_at)
    values
      (v_brief_portal, v_owner, 'job-brief', gen_random_uuid(), repeat('1', 64), 0, 1, clock_timestamp() - interval '31 days'),
      (v_brief_portal, v_owner, 'job-brief', gen_random_uuid(), repeat('2', 64), 0, 1, clock_timestamp() - interval '29 days');
    if exists (select 1 from public.workspace_brief_answer_submissions where request_hash = repeat('1', 64)) then
      raise exception 'expired_submission_not_cleaned';
    end if;
    if not exists (select 1 from public.workspace_brief_answer_submissions where request_hash = repeat('2', 64)) then
      raise exception 'recent_submission_cleaned';
    end if;
    begin
      perform public.cleanup_workspace_brief_answer_submissions(clock_timestamp() - interval '1 day');
      raise exception 'short_retention_accepted';
    exception when others then
      if sqlerrm <> 'receipt_retention_minimum_30_days' then raise; end if;
    end;
    if has_function_privilege('anon', 'public.cleanup_workspace_brief_answer_submissions(timestamptz,integer)', 'execute')
      or has_function_privilege('authenticated', 'public.cleanup_workspace_brief_answer_submissions(timestamptz,integer)', 'execute')
      or not has_function_privilege('service_role', 'public.cleanup_workspace_brief_answer_submissions(timestamptz,integer)', 'execute')
      or has_function_privilege('anon', 'public.cleanup_workspace_brief_answer_submissions_after_insert()', 'execute')
      or has_function_privilege('authenticated', 'public.cleanup_workspace_brief_answer_submissions_after_insert()', 'execute')
      or has_function_privilege('authenticated', 'ilgam_private.brief_answer_text(text)', 'execute')
      or has_function_privilege('authenticated', 'ilgam_private.brief_question_key(text)', 'execute') then
      raise exception 'cleanup_or_helper_privilege_mismatch';
    end if;

    -- 11-a) 기록 테이블은 profiles를 직접 가리키지 않는다(포털 복합 외래키 하나뿐). 계정을 지우면 profiles → 포털 → 기록으로 함께 지워진다.
    if exists (
      select 1 from pg_constraint
      where conrelid = 'public.workspace_brief_answer_submissions'::regclass
        and contype = 'f'
        and confrelid = 'public.profiles'::regclass
    ) then
      raise exception 'direct_profiles_fk_present';
    end if;
    if (select count(*) from public.workspace_brief_answer_submissions where owner_id = v_owner_nodoc) <> 1 then
      raise exception 'nodoc_submission_missing_before_delete';
    end if;
    delete from auth.users where id = v_owner_nodoc;
    if exists (select 1 from public.workspace_brief_answer_submissions where owner_id = v_owner_nodoc)
      or exists (select 1 from public.workspace_revision_portals where owner_id = v_owner_nodoc) then
      raise exception 'account_delete_left_brief_submissions';
    end if;

    -- 10) 권한: 함수는 익명·로그인 사용자·서버가 실행하고, 기록 테이블은 익명·로그인 사용자가 못 읽고 못 쓴다.
    if not has_function_privilege('anon', 'public.submit_workspace_brief_answers(text,jsonb,uuid)', 'execute')
      or not has_function_privilege('authenticated', 'public.submit_workspace_brief_answers(text,jsonb,uuid)', 'execute')
      or not has_function_privilege('service_role', 'public.submit_workspace_brief_answers(text,jsonb,uuid)', 'execute')
      or has_table_privilege('anon', 'public.workspace_brief_answer_submissions', 'select')
      or has_table_privilege('authenticated', 'public.workspace_brief_answer_submissions', 'select')
      or has_table_privilege('anon', 'public.workspace_brief_answer_submissions', 'insert')
      or has_table_privilege('authenticated', 'public.workspace_brief_answer_submissions', 'insert')
      or not (select relrowsecurity from pg_class where oid = 'public.workspace_brief_answer_submissions'::regclass) then
      raise exception 'brief_answer_privilege_mismatch';
    end if;

    raise exception 'public_brief_answers_rollback';
  exception when others then
    if sqlerrm <> 'public_brief_answers_rollback' then raise; end if;
  end;
end
$test$;
