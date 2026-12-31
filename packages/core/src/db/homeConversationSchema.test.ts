import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {OneDb} from "./oneDb.js";
import {Conversations} from "./conversations.js";
import {installHomeConversationSchema} from "./homeConversationSchema.js";
it("adds missing model and effort fields to an old singleton without changing draft or chat identity",()=>{
  const dir=mkdtempSync(join(tmpdir(),"solum-home-schema-")),db=new OneDb({workspaceDir:dir});
  try{
    const chat=new Conversations(db).add(undefined,{message:"fixture earlier",reply:"fixture reply",modelUsed:"local",onDevice:true,context:[],files:[]})!;
    installHomeConversationSchema(db);
    db.sqlite.exec("ALTER TABLE home_conversation DROP COLUMN draft_model; ALTER TABLE home_conversation DROP COLUMN draft_effort; ALTER TABLE home_conversation DROP COLUMN active_effort; ALTER TABLE home_conversation DROP COLUMN legacy_history; ALTER TABLE home_conversation DROP COLUMN active_partial; ALTER TABLE home_conversation DROP COLUMN active_end; ALTER TABLE home_conversation DROP COLUMN active_restored; ALTER TABLE home_conversation DROP COLUMN active_additions;");
    db.sqlite.prepare("UPDATE home_conversation SET conversation_id=?,initialized=1,draft='fixture private draft',draft_private=1,revision=9 WHERE singleton=1").run(chat.id);
    installHomeConversationSchema(db);installHomeConversationSchema(db);
    expect(db.sqlite.prepare("SELECT conversation_id,initialized,draft,draft_private,revision,draft_model,draft_effort,active_effort,legacy_history,active_partial,active_end,active_restored,active_additions FROM home_conversation").get()).toMatchObject({conversation_id:chat.id,initialized:1,draft:"fixture private draft",draft_private:1,revision:9,draft_model:null,draft_effort:null,active_effort:null,legacy_history:0,active_partial:null,active_end:null,active_restored:null,active_additions:null});
    expect(new Conversations(db).turns(chat.id)).toHaveLength(1);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
