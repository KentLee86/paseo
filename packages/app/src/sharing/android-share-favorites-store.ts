import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import {
  moveShareFavoriteKey,
  normalizeShareFavoriteKeys,
  toggleShareFavoriteKey,
} from "./android-share-model";

interface AndroidShareFavoritesState {
  favoriteProjectKeys: string[];
  toggleFavoriteProject: (key: string) => void;
  moveFavoriteProject: (
    key: string,
    direction: "up" | "down",
    visibleKeys?: readonly string[],
  ) => void;
}

const AndroidShareFavoritesPersistedSchema = z.strictObject({
  favoriteProjectKeys: z.array(z.string()).optional(),
});

export const useAndroidShareFavoritesStore = create<AndroidShareFavoritesState>()(
  persist(
    (set) => ({
      favoriteProjectKeys: [],
      toggleFavoriteProject: (key) => {
        set((state) => ({
          favoriteProjectKeys: toggleShareFavoriteKey(state.favoriteProjectKeys, key),
        }));
      },
      moveFavoriteProject: (key, direction, visibleKeys) => {
        set((state) => ({
          favoriteProjectKeys: moveShareFavoriteKey(
            state.favoriteProjectKeys,
            key,
            direction,
            visibleKeys,
          ),
        }));
      },
    }),
    {
      name: "android-share-project-favorites",
      storage: createValidatedPersistStorage(AsyncStorage, AndroidShareFavoritesPersistedSchema),
      partialize: (state) => ({
        favoriteProjectKeys: normalizeShareFavoriteKeys(state.favoriteProjectKeys),
      }),
      version: 1,
    },
  ),
);
