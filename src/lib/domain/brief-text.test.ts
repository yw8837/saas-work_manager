import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { briefAnswerText, briefQuestionKey, briefQuestionLabel } from "@/lib/domain";

// 2026-12-08: 착수 전 질문·고객 답 다듬기 규칙을 서버(ilgam_private.brief_answer_text·brief_question_key, 1단계 brief_pending)와 맞춘다.
// 같은 입력 표(supabase/tests/brief_text_cases.json)를 SQL 시험(scripts/test-native-push-db.mjs)도 쓴다.
type Text = string | { text: string; times: number; before?: string; after?: string };
const expand = (value: Text) => typeof value === "string" ? value : `${value.before ?? ""}${value.text.repeat(value.times)}${value.after ?? ""}`;
const cases = JSON.parse(readFileSync(resolve(process.cwd(), "supabase/tests/brief_text_cases.json"), "utf8")) as {
  answers: { name: string; input: Text; expected: Text; codePoints: number }[];
  questions: { name: string; input: Text; label: Text; key: Text }[];
};

describe("고객 답 다듬기(서버와 같은 입력 표)", () => {
  it.each(cases.answers.map((item) => [item.name, item] as const))("%s", (_, item) => {
    const text = briefAnswerText(expand(item.input));
    expect(text).toBe(expand(item.expected));
    expect(Array.from(text)).toHaveLength(item.codePoints);
  });
});

describe("질문 글: 고객 화면 글과 맞춰 보는 값(서버와 같은 입력 표)", () => {
  it.each(cases.questions.map((item) => [item.name, item] as const))("%s", (_, item) => {
    const label = briefQuestionLabel(expand(item.input));
    expect(label).toBe(expand(item.label));
    expect(briefQuestionKey(expand(item.input))).toBe(expand(item.key));
    // 고객이 화면 글을 그대로 보내면 맞춰 보는 값이 같다.
    expect(briefQuestionKey(label)).toBe(expand(item.key));
  });
});
