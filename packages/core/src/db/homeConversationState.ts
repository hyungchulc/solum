/** Shared wire DTO for the canonical assistant; type-only dependencies, safe in desktop bundles. */
import type { Conversation,ConversationTurn,Unfinished } from "./conversations.js";
import type { AttachmentMeta, Effort } from "../types.js";
import type { QueuedMessage } from "../models/chatQueue.js";
import type { ToolCall,ToolStep } from "../models/chatTools.js";
import type { SolumText } from "../texts.js";
import type { AnswerFeedback } from "../models/answerFeedback.js";

export interface HomeDraft {value:string;onDevice:boolean;attachmentIds:string[];attachments:AttachmentMeta[];revision:number;modelId?:string;effort?:Effort;/** This message goes out in private mode. */privateMode?:true}
export interface HomeActive {
 id:string;message:string;onDevice:boolean;phase:"running"|"waiting"|"cancelling"|"interrupted";startedAt:string;modelId?:string;effort?:Effort;
 waiting?:ToolCall;
 /** A safe explanation of an interruption, available for this daemon session only. */
 problem?:SolumText;
 privateMode?:true;
 /** Real completed/declined receipts already returned by the current tool run, never speculative. */
 tools?:ToolStep[];
 /** What the person added to the running message, in their words and in their order. */
 additions?:{id:string;message:string;device?:string}[];
 /** The paired device that asked it, by its name. */
 device?:string;
 /** The text up to now, as it may be shown: private mode is resolved, and never half a placeholder. */
 partial?:string;
 doing?:HomeDoing;
 /** What ended it, when it is `interrupted`. */
 end?:Unfinished;
 /** The files of a message that has no answer, so that it can be asked again with them. */
 files?:string[];
}
/** What is going on before the next word, from a real event only. */
export interface HomeDoing {kind:"web"|"tool"|"reading"|/** Writing down what is said in a file. */"hearing"|"thinking";name?:string;count?:number}
/** A message that could not go out at once. `joining` goes into a running answer. `held` did not go out by itself, and waits for the person. */
export interface HomeNext {
 id:string;message:string;onDevice:boolean;modelId?:string;effort?:Effort;files:{id:string;name:string}[];createdAt:string;revision:number;privateMode?:true;
 /** Offline: the service of its model was not reached, and it goes out once when that can be. */
 state:"waiting"|"offline"|"joining"|"held";reason?:string|SolumText;
 /** What a `waiting` one waits for: one of the answers that are made, the model on this computer, or the answer that it belongs to. */
 waitsFor?:"room"|"here"|"answer";
 /** As with `HomeActive`. */
 device?:string;
}
/** The answer of a turn while it is written, always whole. `at` grows with each change. */
export interface HomeLive {turn:string;at:number;partial:string;doing?:HomeDoing;ended:boolean}
export interface HomeConversationState {
 /** Private mode is on without a word of the draft: in the settings, or else for all of the conversation. */
 privateMode?:"settings"|"conversation";
 workspaceKey:string;legacyHistory?:boolean;conversation:Conversation|null;turns:(ConversationTurn&{/** What the user thinks of the answer. */rated?:Pick<AnswerFeedback,"id"|"rating"|"reason">;/** The paired device that asked it, by its name. */device?:string;/** Why it got no answer. Solum knows it until it ends. */problem?:SolumText})[];queue:QueuedMessage[];draft:HomeDraft;active?:HomeActive;
 /** Turns that began before `active` and go on beside it, or ended without an answer. In the order in which they began. */
 beside?:HomeActive[];
 /** Only the end of the conversation was asked for: how many turns there are before `turns`, and whether one of them stays on this computer. */
 earlier?:{count:number;here?:true};
 /** Messages that wait to go out, in their order. */
 next?:HomeNext[]
}
