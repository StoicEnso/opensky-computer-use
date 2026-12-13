import test from 'node:test';
import {strict as assert} from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
test('native activity stream observes atomic replacement, deletion, waits and rapid completions without polling',{skip:process.platform!=='darwin', timeout:80000},t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'2026-12-13-activity-feed-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const source=path.join(folder,'main.swift');
  fs.writeFileSync(source,String.raw`
import Foundation
let home=URL(fileURLWithPath:CommandLine.arguments[1])
var last=AgentActivitySnapshot()
let feed=ActivityFeed(home:home){last=$0}
func until(_ condition:()->Bool){
    let end=Date().addingTimeInterval(3)
    while !condition() && end>Date(){RunLoop.main.run(until:Date().addingTimeInterval(0.01))}
    precondition(condition(),"No matching file event within 3 seconds")
}
feed.start()
until { last.sampled > 0 }
let id=UUID().uuidString.lowercased()
let file=home.appendingPathComponent("agent-activity/"+id+".json")
func emit(_ method:String?,_ calls:Int) throws {
    let now=Date().timeIntervalSince1970*1000
    let pending:[[String:Any]]=method.map { [["id":"test","method":$0,"started_at":now]] } ?? []
    let value:[String:Any]=["id":id,"updated_at":now,"day":AgentActivitySnapshot.day(at:now),"pid":getpid(),"name":"Codex",
    "interface":"MCP","schema":1,"pending":pending,"calls":calls,"failed":0,"deferred":0,"duration_ms":100,
    "buckets":[["minute":floor(now/60000)*60000,"calls":Double(calls)]]]
    try JSONSerialization.data(withJSONObject:value).write(to:file,options:.atomic)
}
try emit("browser.batch",0)
until {last.working==1}
for i in 1...30 {try emit(nil,i)}
until {last.calls==30 && last.volume==30 && last.working==0}
try emit("wait.desktop",30)
until {last.waiting==1 && last.working==0}
try emit("browser.tab_handoff",30)
until {last.waiting==0 && last.working==1}
try FileManager.default.removeItem(at:file)
until {last.calls==0 && last.groups.isEmpty}
print("events verified")
`);
  const binary=path.join(folder,'feed');
  // A cold Swift module cache on CI can take longer than the live probe itself.
  const build=spawnSync('swiftc',[source,path.resolve(import.meta.dirname,'../Native/Sources/OpenSkyDaemon/ActivityStore.swift'),'-o',binary],{encoding:'utf8',timeout:60000});
  assert.ifError(build.error);
  assert.equal(build.status,0,build.stderr);
  const probe=spawnSync(binary,[folder],{encoding:'utf8',timeout:10000});
  assert.ifError(probe.error);
  assert.equal(probe.status,0,probe.stderr);assert.match(probe.stdout,/events verified/);
});
