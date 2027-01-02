// What reading of attached files of @solum/core offers, one folder to one file so two domains do not touch the same export list.
export { MOST_LETTERS, PART_BREAK } from "./blocks.js";
export { fileText, forgetFileText, keepFileText, type FileText } from "./fileTexts.js";
export { textIn } from "./plainText.js";
export { kindOf, listed, readPacked, UnreadFile, type FileKind, type ReadElse, type Unread } from "./read.js";
export { isHeard, type FileState, type FileWords, type Unseen } from "./state.js";
