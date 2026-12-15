import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { defaults, decodeBindings, type Bindings } from "./model";
import { getIsElectronMac } from "@/constants/platform";
const key = "desktop.chat.quick-actions.v1";
export const useQuickBindings = create<Bindings>(() => defaults);
let saving = Promise.resolve();
let changed = false;
if (getIsElectronMac()) {
  void AsyncStorage.getItem(key)
    .then((value) => {
      if (!changed) useQuickBindings.setState(decodeBindings(value), true);
      return undefined;
    })
    .catch(() => console.warn("Failed to load quick actions"));
}
export function saveBindings(value: Bindings) {
  changed = true;
  useQuickBindings.setState(value, true);
  saving = saving
    .then(() => AsyncStorage.setItem(key, JSON.stringify(value)))
    .catch(() => console.warn("Failed to save quick actions"));
}
