// Personal-patch copy in Korean and English only, like `live-status/strings.ts`: the i18next
// resources must carry every key in all nine locales.

export interface MotionCopy {
  title: string;
  label: string;
  hint: string;
  /** Shown instead while power saving mode already slows everything down. */
  powerSaveHint: string;
}

const KO: MotionCopy = {
  title: "움직임",
  label: "실행 표시 천천히 움직이기",
  hint: "돌아가는 고리와 로딩 표시를 1초에 두 칸씩만 움직여 배터리를 아낍니다. 끄면 절전 모드일 때만 천천히 움직입니다",
  powerSaveHint:
    "지금은 절전 모드라 이미 천천히 움직입니다. 켜 두면 절전 모드가 아닐 때도 천천히 움직입니다",
};

const EN: MotionCopy = {
  title: "Motion",
  label: "Move running indicators slowly",
  hint: "Moves turning rings and loading marks only twice a second to save battery. When off, they slow down only in power saving mode",
  powerSaveHint:
    "Power saving mode already slows them down. Turn this on to keep them slow at all times",
};

export function motionCopyFor(language: string): MotionCopy {
  return language.toLowerCase().startsWith("ko") ? KO : EN;
}
