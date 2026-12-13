import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

test('overlapping calls share discovery, never dispatch or a stale availability decision',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'2026-12-13-opensky-discovery-'));
  const token='c'.repeat(64);
  fs.writeFileSync(path.join(home,'control-token'),token,{mode:0o600});
  const calls={health:0,status:0,bridge:0,native:0,browser:0};
  let yieldDuringProbe=false;
  function endpoint(browser) {
    return http.createServer(async(req,res)=>{
      const reply=value=>res.end(JSON.stringify(value));
      if(req.url==='/health'){
        calls.health++;reply({service:'OpenSky Computer Use Daemon',version:'1.3.0'});return;
      }
      assert.equal(req.headers.authorization,'Bearer '+token);
      if(req.url==='/status'){
        if(browser){calls.bridge++;reply({service:'OpenSky Browser Bridge',protocol:1,connected:true});return;}
        calls.status++;
        if(yieldDuringProbe)fs.writeFileSync(path.join(home,'interaction-mode.json'),JSON.stringify({mode:'alongside'}));
        reply({ok:true,service:'OpenSky Computer Use Daemon',build_version:'1.4.7'});return;
      }
      if(browser)calls.browser++;else calls.native++;
      for await(const _ of req){}
      reply({ok:true});
    });
  }
  const native=endpoint(false),browser=endpoint(true);
  t.after(()=>{native.close();browser.close();fs.rmSync(home,{recursive:true,force:true});});
  for(const server of [native,browser])await new Promise(r=>server.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{OPENSKY_HOME:home,OPENSKY_PORT:String(native.address().port),OPENSKY_BROWSER_PORT:String(browser.address().port)});
  const {computer_use:sky}=await import('../src/index.mjs');
  await Promise.all(Array.from({length:8},()=>Promise.all([sky.list_apps(),sky.browser_tabs({action:'list'})])));
  assert.deepEqual(calls,{health:1,status:1,bridge:1,native:8,browser:8});
  yieldDuringProbe=true;
  const results=await Promise.all([sky.press_key({keys:['Return']}),sky.press_key({keys:['Escape']})]);
  assert.ok(results.every(r=>r.error_code==='desktop_turn_required'));
  assert.equal(calls.native,8);assert.equal(calls.status,2);
  await sky.browser_tabs({action:'list'});assert.equal(calls.bridge,2);
});
