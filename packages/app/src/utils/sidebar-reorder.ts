export function mergeWithRemainder(input: {
  currentOrder: string[];
  reorderedVisibleKeys: string[];
}): string[] {
  const reorderedSet = new Set(input.reorderedVisibleKeys);
  const remainder = input.currentOrder.filter((key) => !reorderedSet.has(key));
  return [...input.reorderedVisibleKeys, ...remainder];
}

export function hasVisibleOrderChanged(input: {
  currentOrder: string[];
  reorderedVisibleKeys: string[];
}): boolean {
  const visibleSet = new Set(input.reorderedVisibleKeys);
  const currentVisible = input.currentOrder.filter((key) => visibleSet.has(key));
  if (currentVisible.length !== input.reorderedVisibleKeys.length) {
    return true;
  }
  return input.reorderedVisibleKeys.some((key, index) => currentVisible[index] !== key);
}

export type WorkspaceOrderEdge = "top" | "bottom";

/** Move one key across its group, keeping the relative order of all other keys. */
export function moveWorkspaceToEdge(
  keys: readonly string[],
  groupKeys: readonly string[],
  workspaceKey: string,
  edge: WorkspaceOrderEdge,
): string[] | null {
  if (groupKeys.length < 2 || !groupKeys.includes(workspaceKey)) return null;
  const boundary = edge === "top" ? groupKeys[0] : groupKeys.at(-1);
  if (workspaceKey === boundary) return keys.slice();

  const reordered = keys.filter((key) => key !== workspaceKey);
  const boundaryIndex = reordered.findIndex((key) => key === boundary);
  if (boundaryIndex < 0) return null;
  reordered.splice(edge === "top" ? boundaryIndex : boundaryIndex + 1, 0, workspaceKey);
  return reordered;
}
