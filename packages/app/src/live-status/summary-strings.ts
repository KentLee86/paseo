import type { SummaryStrings } from "./summary";

// Kept free of app imports (i18n, stores) so the daemon-side publisher can bundle it.

export type SummaryLanguage = "ko" | "en";

export const SUMMARY_STRINGS: Record<SummaryLanguage, SummaryStrings> = {
  ko: {
    untitled: "제목 없음",
    permission: "권한 요청",
    question: "질문",
    plan: "계획 승인 요청",
    finished: "완료",
    error: "오류로 중단",
    running: "실행 중",
    waiting: "백그라운드 작업 대기",
  },
  en: {
    untitled: "Untitled",
    permission: "Permission",
    question: "Question",
    plan: "Plan approval",
    finished: "Finished",
    error: "Stopped on error",
    running: "Running",
    waiting: "Waiting on background work",
  },
};

/** Korean for any `ko*` language tag, English otherwise. */
export function summaryStringsFor(language: string | undefined): SummaryStrings {
  return language?.startsWith("ko") ? SUMMARY_STRINGS.ko : SUMMARY_STRINGS.en;
}
