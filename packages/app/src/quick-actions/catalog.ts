import { useTranslation } from "react-i18next";
import { useActionRegistry } from "@/actions";
import { shortcutLabelKey } from "@/core-actions";
import { chatActions, copyId, newAgent, type Choice } from "./model";

const keys: Record<string, string> = {
  [newAgent]: "workspace.tabs.actions.newAgent",
  [copyId]: "workspace.tabs.menu.copyAgentId",
  "paseo/workspace.tab.copy-resume-command":
    "workspace.tabs.menu.copyResumeCommand",
  "paseo/workspace.tab.reload-current": "workspace.tabs.menu.reloadAgent",
  "paseo/workspace.tab.rename-current": "workspace.tabs.menu.renameAgent",
  "paseo/workspace.tab.close-left": "workspace.tabs.menu.closeLeft",
  "paseo/workspace.tab.close-right": "workspace.tabs.menu.closeRight",
  "paseo/workspace.tab.close-others": "workspace.tabs.menu.closeOthers",
  "paseo/workspace.setup.show": "workspace.tabs.fallback.workspaceSetup",
};
const korean: Record<string, string> = {
  "paseo/workspace.pin": "채팅 고정",
  "paseo/workspace.archive.undo": "워크스페이스 보관 취소",
  "paseo/workspace.project.pick": "프로젝트 전환",
  "paseo/workspace.rename": "워크스페이스 이름 변경",
  "paseo/workspace.tab.open.changes": "변경사항 열기",
  "paseo/workspace.tab.open.files": "파일 열기",
  "paseo/workspace.tab.open.pull-request": "풀 리퀘스트 열기",
  "paseo/workspace.tab.open.pull-request.side-pane":
    "옆 패널에서 풀 리퀘스트 열기",
  "paseo/workspace.tab.open.pull-request.focused-pane":
    "현재 패널에서 풀 리퀘스트 열기",
  "paseo/message-input.dictation-confirm": "받아쓰기 확인",
};
// Index shortcuts need a number, the switcher needs a modifier release, and file commands need a file tab.
const unsupported = new Set([
  "paseo/workspace.navigate.index",
  "paseo/workspace.tab.navigate.index",
  "paseo/workspace.switcher.next",
  "paseo/workspace.switcher.previous",
  "paseo/workspace.tab.copy-file-path",
  "paseo/workspace.tab.reveal-in-files",
]);
export function useQuickCatalog() {
  const actions = useActionRegistry();
  const { t, i18n } = useTranslation();
  const special: Choice[] = [
    {
      id: chatActions[0],
      label: t("agentStream.quickDirections.back"),
      title: "Back previous chat history",
    },
    {
      id: chatActions[1],
      label: t("agentStream.quickDirections.forward"),
      title: "Forward next chat history",
    },
    {
      id: chatActions[2],
      label: t("agentStream.quickDirections.previousTab"),
      title: "Previous chat tab",
    },
    {
      id: chatActions[3],
      label: t("agentStream.quickDirections.nextTab"),
      title: "Next chat tab",
    },
  ];
  function describe(id: string): Choice {
    const custom = special.find((item) => item.id === id);
    if (custom) return custom;
    const title = actions.getAction(id)?.title ?? id;
    const key = keys[id] ?? shortcutLabelKey(id);
    const label =
      (i18n.language?.startsWith("ko") && korean[id]) ||
      (key ? t(key, { defaultValue: title }) : title);
    return { id, label, title };
  }
  function list() {
    return [
      ...special,
      ...actions
        .listActions()
        .filter((item) => !unsupported.has(item.id))
        .map((item) => describe(item.id)),
    ];
  }
  return { actions, describe, list };
}
