import AsyncStorage from "@react-native-async-storage/async-storage";
import { createQualityPreference } from "./image-quality";

export const imageQuality = createQualityPreference(AsyncStorage);
