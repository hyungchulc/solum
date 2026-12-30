/** Shared wire DTO for the canonical assistant; type-only dependencies, safe in desktop bundles. */
import type { Conversation,ConversationTurn } from "./conversations.js";
import type { AttachmentMeta, Effort } from "../types.js";
import type { QueuedMessage } from "../models/chatQueue.js";
import type { ToolCall,ToolStep } from "../models/chatTools.js";
import type { AnswerFeedback } from "../models/answerFeedback.js";

export interface HomeDraft {value:string;onDevice:boolean;attachmentIds:string[];attachments:AttachmentMeta[];revision:number;modelId?:string;effort?:Effort}
export interface HomeActive {
 id:string;message:string;onDevice:boolean;phase:"running"|"waiting"|"cancelling"|"interrupted";startedAt:string;modelId?:string;effort?:Effort;
 waiting?:ToolCall;
 /** Real completed/declined receipts already returned by the current tool run, never speculative. */
 tools?:ToolStep[];
}
export interface HomeConversationState {
 workspaceKey:string;legacyHistory?:boolean;conversation:Conversation|null;turns:(ConversationTurn&{/** What the user thinks of the answer. */rated?:Pick<AnswerFeedback,"id"|"rating"|"reason">})[];queue:QueuedMessage[];draft:HomeDraft;active?:HomeActive
}
