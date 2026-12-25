/** The page's shortcut tables, written from the keymaps the app ships with. */
import { displayBinding } from "../src/keybinds/normalize.ts";

/** action → bindings, as in `src-tauri/resources/keymaps/`. */
export type Keymap = Record<string, string[]>;

const GROUPS: [title: string, rows: [action: string, does: string][]][] = [
  [
    "Playing",
    [
      ["player.toggle_pause", "Play, pause"],
      ["player.seek_back_small", "5 seconds back"],
      ["player.seek_forward_small", "5 seconds forward"],
      ["player.frame_step_forward", "One picture forward"],
      ["player.speed_down", "Slower"],
      ["player.speed_up", "Faster"],
      ["player.ab_loop_cycle", "Repeat a part"],
      ["queue.next", "Next file"],
    ],
  ],
  [
    "Subtitles and sound",
    [
      ["subtitles.cycle_track", "Next subtitles"],
      ["subtitles.delay_decrease", "Subtitles earlier"],
      ["subtitles.delay_increase", "Subtitles later"],
      ["subtitles.sync_next_cue", "Next line starts now"],
      ["audio.cycle_track", "Next audio track"],
      ["player.volume_up", "Louder"],
      ["player.volume_down", "Quieter"],
      ["player.toggle_mute", "Mute"],
    ],
  ],
  [
    "Window",
    [
      ["window.toggle_fullscreen", "Fullscreen"],
      ["window.toggle_zen", "Hide everything but the film"],
      ["window.toggle_pip", "Small window on top"],
      ["ui.toggle_sidebar", "Sidebar"],
      ["queue.toggle_panel", "Queue"],
      ["ui.toggle_library", "Library"],
    ],
  ],
  [
    "Everything else",
    [
      ["app.open_file", "Open a file"],
      ["app.open_url", "Open a link"],
      ["bookmarks.add", "Bookmark this moment"],
      ["presets.save_current", "Save these settings for the show"],
      ["ui.command_palette", "Search every command"],
      ["ui.show_shortcuts", "All shortcuts"],
    ],
  ],
];

const asHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
/** The page is about the keyboard: mouse, wheel, and media keys are left out. */
const onKeyboard = (binding: string) => !/(^|\+)(Mouse|Wheel|Media)/.test(binding);

export function shortcutTables(keymap: Keymap): string {
  return GROUPS.map(([title, rows]) => {
    const lines = rows.map(([action, does]) => {
      const keys = keymap[action]?.filter(onKeyboard) ?? [];
      const caps = keys.map((key) => `<kbd>${asHtml(displayBinding(key))}</kbd>`).join(" ");
      return `<tr><th scope="row">${asHtml(does)}</th><td>${caps || "not set"}</td></tr>`;
    });
    return `<table><caption>${title}</caption><tbody>${lines.join("")}</tbody></table>`;
  }).join("\n");
}

/** For the test: every action named above must exist. */
export const ACTIONS = GROUPS.flatMap(([, rows]) => rows.map(([action]) => action));
