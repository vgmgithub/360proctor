// GENERATED from packages/shared/flags.json by scripts/gen-flags.mjs — do not edit; run `npm run gen:shared`.

export const EXAM_FLAGS = [
  { type: "no_face", label: "No Face", icon: "👤", threshold: 5, raisedBy: ["primary", "secondary"] },
  { type: "multi_face", label: "Multiple People", icon: "👥", threshold: 5, raisedBy: ["primary", "secondary"] },
  { type: "mobile_detected", label: "Mobile Detected", icon: "📱", threshold: 5, raisedBy: ["primary", "secondary"] },
  { type: "laptop_detected", label: "Extra Device", icon: "💻", threshold: 5, raisedBy: ["primary", "secondary"] },
  { type: "tab_switch", label: "Tab Switch", icon: "🔁", threshold: 3, raisedBy: ["primary"] },
  { type: "looking_away", label: "Looking Away", icon: "👀", threshold: 5, raisedBy: ["primary"] },
  { type: "app_backgrounded", label: "Phone App Left", icon: "📲", threshold: 3, raisedBy: ["secondary"] },
  { type: "pin_exited", label: "Screen Pin Exited", icon: "🔓", threshold: 3, raisedBy: ["secondary"] },
  { type: "call_received", label: "Call Received", icon: "📞", threshold: 2, raisedBy: ["secondary"] },
  { type: "call_answered", label: "Call Answered", icon: "📞", threshold: 2, raisedBy: ["secondary"] },
  { type: "screen_off_attempt", label: "Phone Screen Off", icon: "🌙", threshold: 3, raisedBy: ["secondary"] },
  { type: "phone_moved", label: "Phone Moved", icon: "📳", threshold: 3, raisedBy: ["secondary"] },
] as const;

export type ExamFlagDef  = (typeof EXAM_FLAGS)[number];
export type ExamFlagType = ExamFlagDef['type'];

export const EXAM_FLAG_TYPES: readonly ExamFlagType[] = EXAM_FLAGS.map(f => f.type);
