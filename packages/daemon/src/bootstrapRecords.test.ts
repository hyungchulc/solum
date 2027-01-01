import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OneDb } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bootstrapRecords } from "./bootstrapRecords.js";
import { performance } from "node:perf_hooks";

let folder: string, db: OneDb;
beforeEach(() => {
  folder=mkdtempSync(join(tmpdir(),"bootstrap-records-"));
  db=new OneDb({workspaceDir:folder});
});
afterEach(() => { db.close(); rmSync(folder,{recursive:true,force:true}); vi.restoreAllMocks(); });
const full=()=>bootstrapRecords(db,"workspace",undefined);
const create=(title:string,body="synthetic")=>db.createRecord({type:"note",title,body,provenance:"user_direct"});

it("skips only unchanged records and counts; raw edits, deletion and another workspace invalidate the mark",()=>{
  const record=create("one"), first=full();
  const read=vi.spyOn(db,"recordsAtHand");
  expect(bootstrapRecords(db,"workspace",first.recordsRevision)).toEqual({recordsRevision:first.recordsRevision,recordsUnchanged:true});
  expect(read).not.toHaveBeenCalled();
  db.sqlite.prepare("UPDATE records SET title=? WHERE id=?").run("edited",record.id);
  const edit=bootstrapRecords(db,"workspace",first.recordsRevision);
  expect(edit).toMatchObject({records:[{title:"edited"}]});
  expect(edit.recordsRevision).not.toBe(first.recordsRevision);
  expect(bootstrapRecords(db,"other",edit.recordsRevision)).toMatchObject({records:[{title:"edited"}]});
  db.sqlite.prepare("DELETE FROM records WHERE id=?").run(record.id);
  expect(bootstrapRecords(db,"workspace",edit.recordsRevision)).toMatchObject({records:[]});
});

it("detects another connection and no reusable mark crosses its mid-snapshot commit",()=>{
  const row=create("before"), first=full();
  const other=new DatabaseSync(db.dbPath);
  try {
    other.prepare("UPDATE records SET title=? WHERE id=?").run("external",row.id);
    const changed=bootstrapRecords(db,"workspace",first.recordsRevision);
    expect(changed).toMatchObject({records:[{title:"external"}]});
    expect(changed.recordsRevision).not.toBe(first.recordsRevision);
    const original=db.recordsAtHand.bind(db);
    vi.spyOn(db,"recordsAtHand").mockImplementationOnce(()=>{
      const snapshot=original();
      other.prepare("UPDATE records SET title=? WHERE id=?").run("after snapshot",row.id);
      return snapshot;
    });
    const raced=full();
    expect(raced).toMatchObject({records:[{title:"external"}]});
    expect(raced.recordsRevision).toBeUndefined();
    expect(bootstrapRecords(db,"workspace",changed.recordsRevision)).toMatchObject({records:[{title:"after snapshot"}]});
  } finally { other.close(); }
});

it("does not mark uncommitted data; rollback and reopened DB cannot reuse an old revision",()=>{
  create("stable"); const first=full();
  db.sqlite.exec("BEGIN");
  db.sqlite.exec("UPDATE records SET title='temporary'");
  expect(bootstrapRecords(db,"workspace",first.recordsRevision)).toMatchObject({records:[{title:"temporary"}]});
  expect(bootstrapRecords(db,"workspace",first.recordsRevision).recordsRevision).toBeUndefined();
  db.sqlite.exec("ROLLBACK");
  expect(bootstrapRecords(db,"workspace",first.recordsRevision)).toMatchObject({records:[{title:"stable"}]});
  db.close(); db=new OneDb({workspaceDir:folder});
  expect(bootstrapRecords(db,"workspace",first.recordsRevision)).toMatchObject({records:[{title:"stable"}]});
});

it("large disposable records: no repeated hydration or serialization on unchanged focus",()=>{
  // Exactly 18 MiB synthetic note bodies; never read a real workspace.
  const body="abcde ".repeat(16*1024);
  for(let index=0;index<192;index++)create("note "+index,body);
  const start=performance.now(), initial=full(), encoded=JSON.stringify(initial), initialMs=performance.now()-start;
  const read=vi.spyOn(db,"recordsAtHand");
  const nextStart=performance.now(), next=bootstrapRecords(db,"workspace",initial.recordsRevision), tiny=JSON.stringify(next), conditionalMs=performance.now()-nextStart;
  expect(encoded.length).toBeGreaterThan(18*1024*1024);
  expect(tiny.length).toBeLessThan(120);
  expect(read).not.toHaveBeenCalled();
  console.log("bootstrap synthetic records bytes/full ms/unchanged bytes/ms",Buffer.byteLength(encoded),initialMs.toFixed(2),Buffer.byteLength(tiny),conditionalMs.toFixed(2));
},30000);

it("capture and bookmark changes invalidate both hydrated record data and capture counts",()=>{
  const note=create("note"), first=full();
  const capture=db.createRecord({type:"capture",title:"synthetic capture",body:"fixture",provenance:"user_direct"});
  const changed=bootstrapRecords(db,"workspace",first.recordsRevision);
  expect(changed).toMatchObject({captures:{total:1,listed:1}});
  expect(changed.recordsRevision).not.toBe(first.recordsRevision);
  db.sqlite.prepare("INSERT INTO bookmarks(record_id,created_at) VALUES (?,?)").run(note.id,"2030-01-01T00:00:00.000Z");
  const bookmarked=bootstrapRecords(db,"workspace",changed.recordsRevision);
  expect(bookmarked).toMatchObject({records:expect.arrayContaining([expect.objectContaining({id:note.id,bookmarkedAt:"2030-01-01T00:00:00.000Z"})])});
  expect(bookmarked.recordsRevision).not.toBe(changed.recordsRevision);
  // A capture of the screen is a moment, in its own store (#957).
  db.sqlite.prepare("DELETE FROM moments WHERE id=?").run(capture.id);
  expect(bootstrapRecords(db,"workspace",bookmarked.recordsRevision)).toMatchObject({captures:{total:0,listed:0}});
});
