/** Whether yt-dlp is being downloaded: its buttons rest meanwhile. The core owns the rest. */
import { create } from "zustand";

export const useYtdlpStore = create<{ busy: boolean }>(() => ({ busy: false }));
