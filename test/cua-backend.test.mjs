import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {createCuaBackend} from '../src/cua-backend.mjs';

test('Cua is opt-in, window-bound, and refuses stopped, focused, or consumed targets',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'opensky-cua-fixture-'));
  const socket=path.join(home,'driver.sock');
  const daemon=net.createServer();
  await new Promise(resolve=>daemon.listen(socket,resolve));
  await fs.chmod(socket,0o600);
  t.after(async()=>{await new Promise(resolve=>daemon.close(resolve));await fs.rm(home,{recursive:true,force:true});});
  const env={};
  let stopped=false,foreground=10,clicks=[];
  const request=createCuaBackend({home,env,
    status:async()=>({running:true,cooperation_interlock:true,axTrusted:true,screenRecordingTrusted:true,eventPostingTrusted:true,pid:44,stopped}),
    readMode:()=>({ok:true,interaction_mode:'auto',effective_mode:'alongside'}),
    listApps:async()=>[{id:'fixture',is_running:true,pid:20,windows:[{id:21},{id:22}]}],
    front:async()=>foreground,
    call:async(_binary,_socket,tool,args,screenshot)=>{
      if(tool==='check_permissions')return {accessibility:true,screen_recording:true};
      if(tool==='get_window_state'){
        const png=Buffer.alloc(32);Buffer.from('89504e470d0a1a0a','hex').copy(png);png.writeUInt32BE(100,16);png.writeUInt32BE(200,20);
        await fs.writeFile(screenshot,png);
        return {capture_id:'cua-capture',pid:args.pid,window_id:args.window_id,screenshot_width:100,screenshot_height:200};
      }
      if(tool==='end_session')return {ok:true};
      assert.equal(tool,'click');clicks.push(args);
      return {effect:'unverifiable'};
    }
  });
  assert.equal((await request()).error_code,'cua_not_enabled');
  Object.assign(env,{OPENSKY_CUA_DRIVER:process.execPath,OPENSKY_CUA_SOCKET:socket,OPENSKY_CUA_APPS:'fixture'});
  assert.equal((await request()).ok,true);
  const target={app:'fixture',window_id:21};
  foreground=20;
  assert.equal((await request({...target,action:'observe'})).error_code,'cua_target_in_use');
  foreground=10;
  const capture=(await request({...target,action:'observe'})).capture;
  stopped=true;
  assert.equal((await request({...target,action:'click',capture,x:15,y:20})).error_code,'stopped');
  stopped=false;
  const input={...target,action:'click',capture,x:15,y:20};
  const both=await Promise.all([request(input),request(input)]);
  assert.equal(both.filter(r=>r.ok).length,1);
  assert.equal(both.find(r=>!r.ok).error_code,'cua_capture_stale');
  assert.equal(clicks.length,1);
  assert.equal(clicks[0].window_id,21);
  assert.equal(clicks[0].delivery_mode,'background');
  assert.equal(clicks[0].capture_id,'cua-capture');
  const other=(await request({...target,action:'observe'})).capture;
  assert.equal((await request({...input,window_id:22,capture:other})).error_code,'cua_capture_stale');
  assert.equal(clicks.length,1);
});
