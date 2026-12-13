import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {browserSettings,browserToken,browserPaused,writeBrowserPaused,BROWSER_SERVICE,BROWSER_PROTOCOL,BROWSER_WORKFLOW_VERSION,browserReads} from './settings.mjs';
import {trackAgentOperation} from '../agent-activity.mjs';

const settings=browserSettings();
export async function browserBridgeStatus() {
  const token=browserToken(settings);if(!token)return {ok:false,connected:false,error_code:'browser_setup_required',error:'Install the OpenSky Chrome extension and native host with opensky web install.'};
  try{const response=await fetch(settings.url+'/status',{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(1000)});const state=await response.json();if(!response.ok||state.service!==BROWSER_SERVICE||state.protocol!==BROWSER_PROTOCOL)throw new Error('Incompatible browser bridge or credentials.');return state;}
  catch(error){return {ok:false,connected:false,error_code:'browser_bridge_unavailable',error:error.message};}
}
let pendingBridge;
export async function ensureBrowserBridge() {
  // The broker still validates live ownership, pause, profile and target on
  // every RPC. Only overlapping discovery and startup can share a promise.
  if (!pendingBridge) pendingBridge = probeBridge().finally(()=>{pendingBridge=undefined;});
  return pendingBridge;
}
async function probeBridge() {
  const current=await browserBridgeStatus();if(current.service===BROWSER_SERVICE)return current;
  browserToken(settings,true);
  const log=fs.openSync(path.join(settings.home,'browser-bridge.log'),'a',0o600);
  const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{detached:true,stdio:['ignore',log,log],env:process.env});fs.closeSync(log);child.on('error',()=>{});child.unref();
  const deadline=Date.now()+3000;
  while(Date.now()<deadline){const state=await browserBridgeStatus();if(state.service===BROWSER_SERVICE)return state;await new Promise(r=>setTimeout(r,75));}
  throw new Error('OpenSky browser bridge did not start. Check browser-bridge.log.');
}
export async function browserRequest(method,params={}) {
  return trackAgentOperation(settings.home,`browser.${method}`,()=>performBrowserRequest(method,params));
}
async function performBrowserRequest(method,params={}) {
  if(method==='status')return browserBridgeStatus();
  if(!browserReads.has(method)&&browserPaused(settings))return {ok:false,error_code:'stopped',error:'OpenSky browser control is paused. Resume explicitly before new input.'};
  const state=await ensureBrowserBridge();
  if(!state.connected)return {ok:false,error_code:'browser_extension_disconnected',error:'The OpenSky Chrome extension is not connected. Run opensky web install for the one-time setup; no browser or OS dialog was opened.'};
  const requiresUpdate=['tab_close','tab_handoff','batch'].includes(method)||method==='snapshot'&&
    (params.format!==undefined||params.scope!==undefined||params.since!==undefined);
  if(requiresUpdate){
    const profiles=state.profiles.filter(profile=>!params.profile_id||profile.profile_id===params.profile_id);
    const version=profiles[0]?.extension_version?.split('.').map(Number)??[];
    const workerReady=version.length===3&&(version[0]>1||version[0]===1&&version[1]>=6);
    if(profiles.length===1&&!workerReady){
      // Old workers cannot prove who created a tab. Clean up by releasing it only.
      if(method==='tab_close')method='tab_release';
      else return {ok:false,error_code:'browser_extension_upgrade_required',error:`Reload OpenSky Browser ${BROWSER_WORKFLOW_VERSION} or later from its popup after finishing active work.`};
    }
    if(['tab_handoff','batch'].includes(method)&&state.workflow_tools!==1)return {ok:false,error_code:'browser_bridge_upgrade_required',error:'The active local broker predates these tools. Relaunch it at a quiet checkpoint with opensky web restart.'};
  }
  try {
    const response=await fetch(settings.url+'/rpc',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${browserToken(settings)}`},body:JSON.stringify({method,params}),signal:AbortSignal.timeout(45000)});
    const result=await response.json();
    return method==='tab_release'&&result.ok?{...result,closed:false}:result;
  } catch(error){return {ok:false,error_code:'browser_request_uncertain',error:error.message,outcome:browserReads.has(method)?'Observation unavailable.':'Input may have been delivered. Inspect before repeating; no automatic retry was sent.'};}
}
export async function setBrowserPaused(paused) {
  const token=browserToken(settings);if(!token)return;
  writeBrowserPaused(settings,paused);
  try{await fetch(settings.url+'/pause',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({paused}),signal:AbortSignal.timeout(500)});}catch{/* Persisted choice is checked when the bridge starts. */}
}
export async function shutdownBrowserBridge() {
  const token=browserToken(settings);if(!token)return {ok:true,running:false};
  const state=await browserBridgeStatus();if(state.service!==BROWSER_SERVICE)return {ok:true,running:false};
  const response=await fetch(settings.url+'/shutdown',{method:'POST',headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(1500)});return response.json();
}

/** Restart only the managed broker, leaving the extension's Pause setting intact. */
export async function restartBrowserBridge() {
  const current=await browserBridgeStatus();
  if(!current.ok)return current;
  if(current.workflow_tools===1)return current;
  if(current.pending!==0)return {ok:false,error_code:'browser_busy',error:'Finish active browser requests before upgrading the broker.'};
  const {execFileSync}=await import('node:child_process');
  let command;
  try{command=execFileSync('/bin/ps',['-ww','-p',String(current.pid),'-o','args='],{encoding:'utf8'}).trim();}
  catch{return {ok:false,error_code:'browser_bridge_unavailable',error:'The previous broker has exited. Reconnect the extension.'};}
  const expected=fileURLToPath(new URL('./server.mjs',import.meta.url));
  if(!command.endsWith(' '+expected))return {ok:false,error_code:'browser_bridge_unmanaged',error:'The existing broker belongs to a different installation.'};
  const latest=await browserBridgeStatus();
  if(latest.pid!==current.pid||latest.pending!==0)return {ok:false,error_code:'browser_busy',error:'Broker state changed; inspect before retrying.'};
  try{process.kill(current.pid,'SIGTERM');}
  catch{return {ok:false,error_code:'browser_bridge_unavailable',error:'Could not stop the previous broker. Check browser status before retrying.'};}
  const deadline=Date.now()+4000;
  while(Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,100));
    const state=await browserBridgeStatus();
    if(state.pid!==current.pid){
      const ready=await ensureBrowserBridge();
      return {...ready,next_step:'If Chrome has not reconnected, click Connect in the OpenSky Browser popup.'};
    }
  }
  return {ok:false,error_code:'browser_restart_timeout',error:'The broker did not stop within four seconds.'};
}
