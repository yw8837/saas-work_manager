-- 고객 링크 조회의 brief_pending(아직 답을 받지 않은 착수 전 질문)을 확인한다(migration 20261207120000).
-- 답 안 받은 질문의 글만, 일감에 적힌 순서대로, 최대 5개·각 80자. 빈 글·글이 아닌 값은 건너뛴다.
-- 진행 중 일감(켜진 링크)에서만 채우고, 완료된 일감·질문이 없는 옛 일감은 빈 배열이다. 꺼진 링크·없는 토큰은 행이 없다.
-- 작업자 메모(note)·질문 id는 어떤 열에도 실려 나가지 않는다.
-- 가짜 사용자·가짜 문서만 쓰고, 끝에서 예외로 모두 되돌린다.
do $test$
declare
  v_owner uuid := gen_random_uuid();
  token_brief text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_legacy text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_broken text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_done text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_off text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  token_flag_off text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  v_questions jsonb;
  view_row record;
  view_json text;
  row_count integer;
  v_secret text;
begin
  begin
    v_questions := jsonb_build_array(
      jsonb_build_object('id', 'qid-secret-1', 'question', '첫 질문', 'note', '작업자메모비밀'),
      -- 답을 받은 질문은 빠진다(메모가 있어도).
      jsonb_build_object('id', 'qid-secret-2', 'question', '답 받은 질문', 'answeredAt', '2026-12-01T00:00:00.000Z', 'note', '답메모비밀'),
      -- 빈 글·글이 아닌 값·글이 없는 항목·객체가 아닌 항목은 건너뛴다(5개에 세지 않는다).
      jsonb_build_object('id', 'qid-blank', 'question', '   '),
      jsonb_build_object('id', 'qid-number', 'question', 7),
      jsonb_build_object('id', 'qid-none'),
      to_jsonb('객체 아닌 질문'::text),
      -- 앞뒤 공백을 빼고 80자로 자른다.
      jsonb_build_object('id', 'qid-long', 'question', '  ' || repeat('가', 90) || '  '),
      -- answeredAt이 빈 글이거나 JSON null이면 아직 답을 받지 않은 것이다.
      jsonb_build_object('id', 'qid-empty-answer', 'question', '셋째', 'answeredAt', ''),
      jsonb_build_object('id', 'qid-null-answer', 'question', '넷째', 'answeredAt', null),
      jsonb_build_object('id', 'qid-5', 'question', '다섯째'),
      -- 여섯째부터는 잘린다.
      jsonb_build_object('id', 'qid-6', 'question', '여섯째 넘침')
    );

    insert into auth.users (id, raw_user_meta_data) values (v_owner, '{}'::jsonb);
    insert into public.workspace_documents(owner_id, state) values (v_owner, jsonb_build_object(
      'version', 2, 'packages', '[]'::jsonb, 'options', '[]'::jsonb, 'settings', '{}'::jsonb,
      'jobs', jsonb_build_array(
        jsonb_build_object(
          'id', 'job-brief', 'title', '질문 일감', 'revisionPortalToken', token_brief, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 2,
          'intakeItems', jsonb_build_array(jsonb_build_object('id', 'i1', 'label', '로고 원본 파일')),
          'briefQuestions', v_questions
        ),
        -- 질문 칸이 없는 옛 일감.
        jsonb_build_object(
          'id', 'job-legacy', 'title', '옛 일감', 'revisionPortalToken', token_legacy, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1
        ),
        -- 질문 칸이 배열이 아닌 일감.
        jsonb_build_object(
          'id', 'job-broken', 'title', '깨진 일감', 'revisionPortalToken', token_broken, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'briefQuestions', '질문'
        ),
        -- 링크를 켠 채 완료: 행은 나오지만 남은 질문은 비어 있다.
        jsonb_build_object(
          'id', 'job-done', 'title', '완료 일감', 'revisionPortalToken', token_done, 'status', 'completed',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'completedAt', '2026-12-05T05:00:00.000Z',
          'briefQuestions', v_questions
        ),
        -- 진행 중이지만 포털이 꺼진 일감과, 일감 쪽 링크 표시가 꺼진 일감.
        jsonb_build_object(
          'id', 'job-off', 'title', '끈 일감', 'revisionPortalToken', token_off, 'status', 'active',
          'revisionPortalEnabled', true, 'revisionLimit', 1, 'briefQuestions', v_questions
        ),
        jsonb_build_object(
          'id', 'job-flag-off', 'title', '링크 끈 일감', 'revisionPortalToken', token_flag_off, 'status', 'active',
          'revisionPortalEnabled', false, 'revisionLimit', 1, 'briefQuestions', v_questions
        )
      )
    ));
    insert into public.workspace_revision_portals(owner_id, job_key, token_hash, enabled) values
      (v_owner, 'job-brief', encode(extensions.digest(token_brief, 'sha256'), 'hex'), true),
      (v_owner, 'job-legacy', encode(extensions.digest(token_legacy, 'sha256'), 'hex'), true),
      (v_owner, 'job-broken', encode(extensions.digest(token_broken, 'sha256'), 'hex'), true),
      (v_owner, 'job-done', encode(extensions.digest(token_done, 'sha256'), 'hex'), false),
      (v_owner, 'job-off', encode(extensions.digest(token_off, 'sha256'), 'hex'), false),
      (v_owner, 'job-flag-off', encode(extensions.digest(token_flag_off, 'sha256'), 'hex'), true);

    -- 1) 답 안 받은 질문 글만, 순서대로, 5개·80자. 다른 열(받을 자료)은 그대로다.
    select * into view_row from public.get_workspace_revision_view(token_brief);
    if pg_typeof(view_row.brief_pending)::text <> 'text[]' then
      raise exception 'brief_type_mismatch: %', pg_typeof(view_row.brief_pending);
    end if;
    if view_row.brief_pending is distinct from array['첫 질문', repeat('가', 80), '셋째', '넷째', '다섯째']::text[] then
      raise exception 'brief_pending_mismatch: %', view_row.brief_pending;
    end if;
    if view_row.intake_pending <> '["로고 원본 파일"]'::jsonb or view_row.job_status <> 'active' then
      raise exception 'brief_other_columns_mismatch: % %', view_row.intake_pending, view_row.job_status;
    end if;

    -- 2) 작업자 메모·질문 id·답 받은 질문·잘린 질문은 어떤 열에도 실려 나가지 않는다.
    view_json := to_jsonb(view_row)::text;
    foreach v_secret in array array[
      '작업자메모비밀', '답메모비밀', 'qid-', 'note', 'answeredAt', '답 받은 질문', '여섯째', '객체 아닌 질문'
    ] loop
      if strpos(view_json, v_secret) > 0 then
        raise exception 'brief_private_field_leaked: % in %', v_secret, view_json;
      end if;
    end loop;

    -- 3) 질문이 없는 옛 일감·질문 칸이 배열이 아닌 일감은 빈 배열이다(null 아님, intake_pending의 빈 목록과 같은 관례).
    select * into view_row from public.get_workspace_revision_view(token_legacy);
    if view_row.brief_pending is distinct from '{}'::text[] or view_row.intake_pending <> '[]'::jsonb then
      raise exception 'legacy_brief_mismatch: % %', view_row.brief_pending, view_row.intake_pending;
    end if;
    select * into view_row from public.get_workspace_revision_view(token_broken);
    if view_row.brief_pending is distinct from '{}'::text[] then
      raise exception 'broken_brief_mismatch: %', view_row.brief_pending;
    end if;

    -- 4) 링크를 켠 채 완료한 일감: 행은 나오지만 남은 질문은 비어 있다.
    select * into view_row from public.get_workspace_revision_view(token_done);
    if view_row.job_status is distinct from 'completed' or view_row.brief_pending is distinct from '{}'::text[] then
      raise exception 'completed_brief_mismatch: % %', view_row.job_status, view_row.brief_pending;
    end if;

    -- 5) 꺼진 링크(포털 끔·일감 링크 표시 끔)와 없는 토큰은 행이 없다.
    select count(*) into row_count from public.get_workspace_revision_view(token_off);
    if row_count <> 0 then raise exception 'disabled_portal_visible'; end if;
    select count(*) into row_count from public.get_workspace_revision_view(token_flag_off);
    if row_count <> 0 then raise exception 'disabled_flag_visible'; end if;
    select count(*) into row_count from public.get_workspace_revision_view(repeat('b', 43));
    if row_count <> 0 then raise exception 'fake_token_visible'; end if;

    -- 6) 다시 만든 함수에도 권한이 그대로다: 익명·로그인 사용자·서버는 조회 함수만, 문서 테이블은 못 읽는다.
    if not has_function_privilege('anon', 'public.get_workspace_revision_view(text)', 'execute')
      or not has_function_privilege('authenticated', 'public.get_workspace_revision_view(text)', 'execute')
      or not has_function_privilege('service_role', 'public.get_workspace_revision_view(text)', 'execute')
      or has_table_privilege('anon', 'public.workspace_documents', 'select') then
      raise exception 'privilege_mismatch';
    end if;

    raise exception 'public_revision_brief_pending_rollback';
  exception when others then
    if sqlerrm <> 'public_revision_brief_pending_rollback' then raise; end if;
  end;
end
$test$;
