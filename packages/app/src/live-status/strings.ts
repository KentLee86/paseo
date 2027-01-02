import { i18n } from "@/i18n/i18next";
import type { SummaryStrings } from "./summary";
import { SUMMARY_STRINGS } from "./summary-strings";

// Personal-patch copy in Korean and English only. It stays out of the i18next resources because
// those must carry every key in all nine locales (src/i18n/resources.test.ts).

export interface LiveStatusSettingsStrings {
  sectionTitle: string;
  enabledLabel: string;
  enabledHint: string;
  overlayLabel: string;
  overlayHint: string;
  overlayOpacityLabel: string;
  overlayStashStyleLabel: string;
  overlayStashStyleHint: string;
  overlayStashStylePeek: string;
  overlayStashStyleHandle: string;
  overlayRevealLabel: string;
  overlayRevealHint: string;
  overlayRevealAll: string;
  overlayRevealImportant: string;
  overlayRevealOff: string;
  overlayRevealSecondsLabel: string;
  overlayRevealSeconds(seconds: number): string;
  overlayPermissionLabel: string;
  overlayPermissionHint: string;
  overlayPermissionAction: string;
  appDetailsLabel: string;
  appDetailsAction: string;
  notificationPermissionLabel: string;
  notificationPermissionHint: string;
  notificationPermissionAction: string;
  batteryLabel: string;
  batteryHint: string;
  batteryAction: string;
  showInAppLabel: string;
  startOnBootLabel: string;
  lockscreenTitle: string;
  lockNotificationLabel: string;
  lockNotificationOn: string;
  lockNotificationOff: string;
  lockNotificationAction: string;
  notificationStyleLabel: string;
  notificationStyleHint: string;
  notificationStylePicker: string;
  notificationStyleLiveUpdate: string;
  liveUpdateLabel: string;
  liveUpdateUnsupported: string;
  liveUpdateDisabledByPicker: string;
  liveUpdateOff: string;
  liveUpdateShowing: string;
  liveUpdateAllowed: string;
  liveUpdateAction: string;
  lockDetailLabel: string;
  lockDetailHint: string;
  widgetLabel: string;
  widgetAction: string;
  widgetCount(count: number): string;
  galaxyGuideLabel: string;
  galaxyGuide: string;
  pushLabel: string;
  pushConnected: string;
  pushConnecting: string;
  pushOff: string;
  pushAuthError: string;
  pushClear: string;
  actionFailed: string;
}

export interface LiveStatusCopy {
  summary: SummaryStrings;
  settings: LiveStatusSettingsStrings;
}

const KO: LiveStatusCopy = {
  summary: SUMMARY_STRINGS.ko,
  settings: {
    sectionTitle: "진행 상황 상시 표시",
    enabledLabel: "진행 상황 상시 표시",
    enabledHint: "채팅 진행 상황을 알림과 플로팅 창에 계속 표시합니다",
    overlayLabel: "플로팅 창",
    overlayHint: "다른 앱을 쓰는 동안 작은 창으로 표시합니다. 끌어서 원하는 자리에 둡니다",
    overlayOpacityLabel: "플로팅 창 불투명도",
    overlayStashStyleLabel: "가장자리 숨김 모양",
    overlayStashStyleHint: "창을 좌우 화면 끝으로 밀어 숨겼을 때 보이는 형태",
    overlayStashStylePeek: "본체 살짝 보이기 (PiP)",
    overlayStashStyleHandle: "얇은 손잡이 탭",
    overlayRevealLabel: "숨긴 창 잠깐 보이기",
    overlayRevealHint:
      "가장자리에 숨긴 동안 내용이 바뀌면 잠깐 나와 보여주고 다시 들어갑니다. 완료를 읽거나 결정에 답한 것은 제외합니다",
    overlayRevealAll: "바뀔 때마다",
    overlayRevealImportant: "결정 필요·완료만",
    overlayRevealOff: "나오지 않음",
    overlayRevealSecondsLabel: "나와 있는 시간",
    overlayRevealSeconds: (seconds) => `${seconds}초`,
    overlayPermissionLabel: "다른 앱 위에 표시",
    overlayPermissionHint:
      "스위치가 회색이거나 '제한된 설정' 안내가 뜨면: 앱 정보 → 오른쪽 위 ⋮ → '제한된 설정 허용'을 누른 뒤 다시 시도하세요",
    overlayPermissionAction: "권한 설정 열기",
    appDetailsLabel: "앱 정보",
    appDetailsAction: "앱 정보 열기",
    notificationPermissionLabel: "알림 권한",
    notificationPermissionHint: "잠금 화면 표시에 필요합니다. 없어도 플로팅 창은 동작합니다",
    notificationPermissionAction: "허용",
    batteryLabel: "배터리 최적화 제외(선택)",
    batteryHint:
      "표시가 자주 '연결 끊김'이 되면 켜세요. 삼성은 설정 → 배터리 → 백그라운드 사용 제한 → '절전 상태로 전환되지 않는 앱'에도 추가하세요",
    batteryAction: "제외 요청",
    showInAppLabel: "Paseo 안에서도 표시",
    startOnBootLabel: "부팅 후 자동 시작",
    lockscreenTitle: "잠금 화면",
    lockNotificationLabel: "잠금 화면 알림",
    lockNotificationOn: "켜짐",
    lockNotificationOff: "꺼짐 — 알림 설정에서 '진행 상황 상시 표시'를 켜세요",
    lockNotificationAction: "알림 설정",
    notificationStyleLabel: "알림창 표시 방식",
    notificationStyleHint:
      "평상시 건수만 접어 두고 내렸을 때 작업자를 바로 고르거나, 기존 Now Bar 고정을 씁니다",
    notificationStylePicker: "접기 · 작업자 선택",
    notificationStyleLiveUpdate: "Live Update (Now Bar·상태 바 칩)",
    liveUpdateLabel: "Live Update(Now Bar·상태 바 칩)",
    liveUpdateUnsupported: "이 Android 버전은 지원하지 않습니다",
    liveUpdateDisabledByPicker: "'접기 · 작업자 선택' 사용 중에는 비활성",
    liveUpdateOff: "꺼져 있음",
    liveUpdateShowing: "표시 중",
    liveUpdateAllowed: "허용됨(진행 중인 채팅이 있을 때 표시)",
    liveUpdateAction: "설정 열기",
    lockDetailLabel: "채팅 제목·상태 줄 표시",
    lockDetailHint: "끄면 잠금 화면·펼친 알림과 위젯에 건수만 보입니다",
    widgetLabel: "위젯",
    widgetAction: "홈 화면에 위젯 추가",
    widgetCount: (count) => `${count}개 배치됨`,
    galaxyGuideLabel: "갤럭시 안내",
    galaxyGuide:
      "잠금 화면에서 내용을 보려면 설정 > 알림 > 잠금화면 알림을 '카드'로 바꾸세요. 잠금 화면·AOD 위젯은 Good Lock > LockStar 에서 추가합니다. 재부팅 뒤 위젯이 사라지면 LockStar 를 한 번 여세요.",
    pushLabel: "화면이 꺼진 동안 갱신",
    pushConnected: "연결됨",
    pushConnecting: "연결 중",
    pushOff: "꺼짐",
    pushAuthError: "인증 오류",
    pushClear: "해제",
    actionFailed: "설정 화면을 열지 못했습니다",
  },
};

const EN: LiveStatusCopy = {
  summary: SUMMARY_STRINGS.en,
  settings: {
    sectionTitle: "Live status",
    enabledLabel: "Live status",
    enabledHint: "Keep chat progress in a notification and a floating window",
    overlayLabel: "Floating window",
    overlayHint: "Show a small window while you use other apps. Drag it anywhere",
    overlayOpacityLabel: "Floating window opacity",
    overlayStashStyleLabel: "Edge hide style",
    overlayStashStyleHint: "How the window looks when tucked past the left or right edge",
    overlayStashStylePeek: "Peek original (PiP)",
    overlayStashStyleHandle: "Slim handle tab",
    overlayRevealLabel: "Peek out on changes",
    overlayRevealHint:
      "While tucked at the edge, slide out briefly when something changes, except when you read a finish or answer a request",
    overlayRevealAll: "Every change",
    overlayRevealImportant: "Decisions and finishes only",
    overlayRevealOff: "Stay hidden",
    overlayRevealSecondsLabel: "Time shown",
    overlayRevealSeconds: (seconds) => `${seconds} s`,
    overlayPermissionLabel: "Display over other apps",
    overlayPermissionHint:
      "If the switch is grey or a 'Restricted setting' notice appears: App info → ⋮ (top right) → 'Allow restricted settings', then try again",
    overlayPermissionAction: "Open permission",
    appDetailsLabel: "App info",
    appDetailsAction: "Open app info",
    notificationPermissionLabel: "Notification permission",
    notificationPermissionHint: "Needed for the lock screen. The floating window works without it",
    notificationPermissionAction: "Allow",
    batteryLabel: "Ignore battery optimization (optional)",
    batteryHint:
      "Turn on if the status often shows 'Disconnected'. On Samsung also add Paseo under Settings → Battery → Background usage limits → 'Never sleeping apps'",
    batteryAction: "Request",
    showInAppLabel: "Show inside Paseo too",
    startOnBootLabel: "Start after reboot",
    lockscreenTitle: "Lock screen",
    lockNotificationLabel: "Lock screen notification",
    lockNotificationOn: "On",
    lockNotificationOff: "Off — turn on 'Live status' in notification settings",
    lockNotificationAction: "Notification settings",
    notificationStyleLabel: "Notification style",
    notificationStyleHint:
      "Collapse to counts and pick an agent when expanded, or keep the pinned Now Bar",
    notificationStylePicker: "Collapsible · agent picker",
    notificationStyleLiveUpdate: "Live Update (Now Bar, status bar chip)",
    liveUpdateLabel: "Live Update (Now Bar, status bar chip)",
    liveUpdateUnsupported: "Not supported on this Android version",
    liveUpdateDisabledByPicker: "Inactive while 'Collapsible · agent picker' is selected",
    liveUpdateOff: "Off",
    liveUpdateShowing: "Showing",
    liveUpdateAllowed: "Allowed (shown while a chat is in progress)",
    liveUpdateAction: "Open settings",
    lockDetailLabel: "Show chat titles and status lines",
    lockDetailHint:
      "When off, the lock screen, expanded notification and widget show counts only",
    widgetLabel: "Widget",
    widgetAction: "Add widget to home screen",
    widgetCount: (count) => `${count} placed`,
    galaxyGuideLabel: "Galaxy tips",
    galaxyGuide:
      "To see content on the lock screen, set Settings > Notifications > Lock screen notifications to 'Card'. Lock screen and AOD widgets are added in Good Lock > LockStar. If widgets disappear after a reboot, open LockStar once.",
    pushLabel: "Updates while the screen is off",
    pushConnected: "Connected",
    pushConnecting: "Connecting",
    pushOff: "Off",
    pushAuthError: "Authentication error",
    pushClear: "Clear",
    actionFailed: "Could not open the settings screen",
  },
};

export function liveStatusCopyFor(language: string | undefined): LiveStatusCopy {
  return language?.startsWith("ko") ? KO : EN;
}

export function liveStatusCopy(): LiveStatusCopy {
  return liveStatusCopyFor(i18n.resolvedLanguage ?? i18n.language);
}
