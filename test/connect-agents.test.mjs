import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {wrapperSource} from '../scripts/install.mjs';
import {connectAgents,guideChrome} from '../src/connect-agents.mjs';
const name='opensky-computer-use';
const put=(file,text,mode=0o600)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text,{mode});};
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'2026-12-13-agent setup ')),p=f=>path.join(home,f);
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const runtime=p('different prefix/share/opensky'),launcher=p('different prefix/bin/opensky-mcp');
  put(path.join(runtime,'.opensky-install.json'),JSON.stringify({product:name,runtime,launchers:[launcher]}));
  put(launcher,wrapperSource(runtime,p('Applications/OpenSky.app'),'mcp-server.mjs'),0o700);
  const options={home,runtime,env:{PATH:p('tools')},applications:[p('Applications')],browser:async()=>({connected:false})};
  return {home,p,options,runtime,launcher};
}
test('connect discovers only installed agents, preserves other entries and creates private backups once',async t=>{
  const {options,p,runtime,launcher}=fixture(t);
  assert.deepEqual((await connectAgents(options)).clients,[]);
  for(const bin of ['t3','agy','gemini','opencode'])put(p('tools/'+bin),'',0o700);
  for(const app of ['Cursor','Google Chrome'])fs.mkdirSync(p('Applications/'+app+'.app'),{recursive:true});
  const t3=p('.t3/userdata/settings.json'),cursor=p('.cursor/mcp.json');
  const original='{"nested":{"mcpServers":{}},"n":12345678901234567890,"mcpServers":{"existing":{"command":"preserve"}}}';
  put(t3,original);
  const plan=await connectAgents({...options,dryRun:true});
  assert.equal(plan.clients.length,6);assert.equal(fs.existsSync(cursor),false);
  assert.equal(fs.existsSync(path.join(runtime,'browser-host')),false);
  const first=await connectAgents(options);assert.equal(first.ok,true);
  assert.equal(first.clients.filter(c=>c.status==='added').length,5);
  assert.equal(first.clients.at(-1).status,'waiting_for_extension');
  assert.equal(json(t3).mcpServers.existing.command,'preserve');assert.match(fs.readFileSync(t3,'utf8'),/12345678901234567890/);
  for(const f of [t3,cursor,p('.gemini/config/mcp_config.json'),p('.gemini/settings.json')])assert.equal(json(f).mcpServers[name].command,launcher);
  assert.deepEqual(json(p('.config/opencode/opencode.json')).mcp[name],{type:'local',command:[launcher]});
  const second=await connectAgents({...options,browser:async()=>({connected:true})});
  assert.equal(second.clients.filter(c=>c.status==='configured').length,5);
  assert.equal(second.clients.at(-1).status,'connected');
  const backups=path.join(runtime,'client-backups'),files=fs.readdirSync(backups);assert.equal(files.length,1);
  const file=path.join(backups,files[0]);assert.equal(fs.readFileSync(file,'utf8'),original);assert.equal(fs.statSync(file).mode&0o777,0o600);
});
test('protect disabled registrations, aliases, invalid JSON, symlinks and custom Chrome hosts',async t=>{
  const {options,p}=fixture(t);
  for(const bin of ['t3','agy','gemini','opencode'])put(p('tools/'+bin),'',0o700);
  const files={'.t3/userdata/settings.json':'{"mcpServers":{"opensky-computer-use":{"enabled":false}}}',
    '.gemini/config/mcp_config.json':'{"mcpServers":{"opensky":{"command":"owner"}}}',
    '.gemini/settings.json':'{invalid','.cursor/mcp.json':'{"mcpServers":{"opensky-computer-use":{"command":"other"}}}',
    'Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.opensky.browser.json':'{}'};
  for(const [f,v] of Object.entries(files))put(p(f),v);
  fs.mkdirSync(p('.config/opencode'),{recursive:true});fs.symlinkSync(p('.cursor/mcp.json'),p('.config/opencode/opencode.json'));
  const {ok,clients}=await connectAgents(options);assert.equal(ok,false);
  assert.deepEqual(clients.map(x=>x.status),['disabled_preserved','conflict_preserved','alias_preserved','review_file','review_file','review_host']);
  for(const [f,v] of Object.entries(files))assert.equal(fs.readFileSync(p(f),'utf8'),v);
});
test('Codex uses its own CLI, verifies readback and preserves an explicit disable',async t=>{
  const {options,p,launcher}=fixture(t);put(p('tools/codex'),'',0o700);
  let cfg,writes=0;
  options.run=async(cmd,args)=>{
    assert.equal(cmd,p('tools/codex'));
    if(args[1]==='add'){writes++;assert.deepEqual(args,['mcp','add',name,'--',launcher]);cfg={transport:{command:launcher,args:[]}};return {};}
    if(!cfg)throw Object.assign(Error('missing'),{stderr:'No MCP server named test'});
    return {stdout:JSON.stringify(cfg)};
  };
  for(const expected of ['added','configured'])assert.equal((await connectAgents(options)).clients[0].status,expected);
  cfg.enabled=false;assert.equal((await connectAgents(options)).clients[0].status,'disabled_preserved');assert.equal(writes,1);
});
test('Chrome guidance waits for a real handshake and never opens a connected or paused session',async()=>{
  for(const state of ['connected','paused'])assert.equal(await guideChrome({status:async()=>({[state]:true}),open:()=>assert.fail()}),state);
  let n=0;const windows=[];
  const status=await guideChrome({folder:'/fixture',open:async(...args)=>windows.push(args),log:()=>{},sleep:async()=>{},status:async()=>({connected:++n===3})});
  assert.equal(status,'connected');assert.deepEqual(windows,[['-a','Google Chrome','chrome://extensions/'],['-R','/fixture']]);
});
