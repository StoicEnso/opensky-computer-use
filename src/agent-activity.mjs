import {mkdirSync,writeFileSync,renameSync,readFileSync,readdirSync,lstatSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import nodeProcess from 'node:process';

const proc=globalThis.process??nodeProcess;
const allowed=new Set(['native.list_apps','native.get_app_state','native.click','native.drag','native.scroll','native.set_value','native.type_text','native.press_key','native.paste','native.perform_secondary_action','native.select_text','native.manage_window','native.run_applescript','native.screenshot_screen','browser.tabs_list','browser.tab_open','browser.tab_claim','browser.tab_navigate','browser.tab_close','browser.tab_release','browser.snapshot','browser.frames','browser.click','browser.fill','browser.upload','browser.press_key','browser.select_option','browser.screenshot',
  'browser.batch','browser.tab_handoff','cua.observe','cua.click',
  'native.cursor_move','native.cursor_wiggle','native.cursor_highlight','native.cursor_dismiss','native.cursor_demo']);
const waits=new Set(['wait.desktop','wait.alongside']);
const names=new Set(['Claude Code','Claude','Codex','Antigravity','Cursor','Terminal','JavaScript','MCP client']);
const cleanName=name=>names.has(name)?name:'MCP client';
const cleanTransport=value=>['MCP','CLI','SDK'].includes(value)?value:'SDK';
const outcomes=new Set(['success','failed','deferred','yielded']);
const deferred=new Set(['desktop_turn_required','stopped','desktop_yielded']);
const filePattern=/^[a-f0-9-]{36}\.json$/;
const dayAt=ms=>{const d=new Date(ms);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const living=pid=>{try{proc?.kill(pid,0);return !!proc;}catch(error){return error.code==='EPERM';}};
let identity={name:proc?.env?.CLAUDECODE?'Claude Code':'JavaScript',interface:'SDK'};
const recorders=new Map();

export function activityClientName(name='') {
  if(/claude.*code/i.test(name))return 'Claude Code';
  if(/claude/i.test(name))return 'Claude';
  if(/codex|chatgpt/i.test(name))return 'Codex';
  if(/antigravity/i.test(name))return 'Antigravity';
  if(/cursor/i.test(name))return 'Cursor';
  return 'MCP client';
}

export function configureActivityClient({name,interface:transport='MCP'}={}) {
  identity={name:transport==='CLI'?'Terminal':activityClientName(name),interface:transport==='CLI'?'CLI':'MCP'};
  for(const recorder of recorders.values())recorder.identify(identity);
}

// A shared hourly lease moves the 48h retention scan off the first call of
// every short-lived CLI. A losing process still records its request.
function prune(home,directory,time) {
  const lease=path.join(home,'.activity-maintenance');
  try{
    const info=lstatSync(lease,{throwIfNoEntry:false});
    if(info){
      if(!info.isFile()||info.isSymbolicLink()||Math.abs(time-info.mtimeMs)<3600000)return;
      rmSync(lease);
    }
    writeFileSync(lease,'',{mode:0o600,flag:'wx'});
    for(const name of readdirSync(directory)){
      if(!filePattern.test(name))continue;
      const file=path.join(directory,name);
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if(stat?.isFile()&&stat.mtimeMs<time-172800000)rmSync(file,{force:true});
    }
  }catch{/* Retention is independent of recording and dispatch. */}
}

/** Only fixed operation names, aggregate counts and timestamps enter the store. */
export function createActivityRecorder({home,pid=proc?.pid,now=Date.now,id=randomUUID(),client=identity}={}) {
  const directory=path.join(home,'agent-activity');
  const daily=()=>({calls:0,failed:0,deferred:0,duration_ms:0,background:0,desktop:0,yielded:0,recovered:0});
  const state={schema:1,id,pid,updated_at:0,day:dayAt(now()),...daily(),pending:[],buckets:[]};
  const interrupted=new Map();
  let initialized=false;
  const persist=()=>{
    let temporary;
    try {
      if(!initialized){
        mkdirSync(directory,{recursive:true,mode:0o700});
        if(!lstatSync(directory).isDirectory()||!filePattern.test(id+'.json'))return;
        initialized=true;
        prune(home,directory,now());
      }
      state.name=cleanName(client.name);state.interface=cleanTransport(client.interface);
      state.updated_at=now();
      temporary=path.join(directory,`.${id}.${randomUUID()}.tmp`);
      writeFileSync(temporary,JSON.stringify(state)+'\n',{mode:0o600,flag:'wx'});
      renameSync(temporary,path.join(directory,id+'.json'));
      temporary=undefined;
    }catch{/* Optional local counters must never block or retry input. */}
    finally{if(temporary)try{rmSync(temporary,{force:true});}catch{}}
  };
  return {
    identify(value){client=value;},
    begin(method){
      if(!allowed.has(method)&&!waits.has(method))return ()=>{};
      const request={id:randomUUID(),method,started_at:now()};
      state.pending.push(request);persist();
      let finished=false;
      return (result,route)=>{
        if(finished)return;finished=true;
        state.pending=state.pending.filter(item=>item!==request);
        if(waits.has(method)){persist();return;}
        const time=now(),day=dayAt(time);
        if(state.day!==day){state.day=day;Object.assign(state,daily());interrupted.clear();}
        state.calls++;
        state.duration_ms+=Math.min(120000,Math.max(0,time-request.started_at));
        const failed=result?.ok===false, yielded=failed&&result.error_code==='desktop_yielded';
        const blocked=failed&&(result.deferred===true||deferred.has(result.error_code));
        const outcome=yielded?'yielded':blocked?'deferred':failed?'failed':'success';
        if(blocked)state.deferred++;else if(failed)state.failed++;
        if(yielded)state.yielded++;
        if(failed)interrupted.set(method,time);
        else{
          const last=interrupted.get(method);
          if(last!==undefined&&request.started_at>=last&&time-last<=60000)state.recovered++;
          interrupted.delete(method);
          if(method.startsWith('browser.')||method.startsWith('cua.')||route==='background')state.background++;
          else if(route==='desktop')state.desktop++;
        }
        state.last={method,outcome,at:time};
        const minute=Math.floor(time/60000)*60000;
        state.buckets=state.buckets.filter(bin=>bin.minute>=minute-14*60000);
        let bin=state.buckets.find(bin=>bin.minute===minute);
        if(!bin){bin={minute,calls:0};state.buckets.push(bin);}bin.calls++;
        persist();
      };
    }
  };
}

export async function trackAgentOperation(home,method,operation) {
  if((!allowed.has(method)&&!waits.has(method))||proc?.env?.OPENSKY_ACTIVITY==='0')return operation();
  let recorder=recorders.get(home);
  if(!recorder){recorder=createActivityRecorder({home});recorders.set(home,recorder);}
  const finish=recorder.begin(method);
  let route;
  try{const result=await operation(value=>{route=value;});finish(result,route);return result;}
  catch(error){finish({ok:false});throw error;}
}

export function readAgentActivity({home=proc?.env?.OPENSKY_HOME||path.join(os.homedir(),'.local/share/opensky'),now=Date.now,isAlive=living}={}) {
  const time=now(),minute=Math.floor(time/60000)*60000;
  const bins=Array.from({length:15},(_,i)=>({minute:minute-(14-i)*60000,calls:0}));
  const result={ok:true,schema:1,working:0,waiting:0,recent:0,background:0,desktop:0,recovered:0,yielded:0,successful:0,history:[],calls:0,failed:0,deferred:0,average_ms:0,clients:[],buckets:bins,coverage:'Instrumented MCP, CLI and SDK clients; shared connections count once. Older clients need reconnecting. Raw native callers are not included.'};
  let duration=0,files=[];const today=dayAt(time);
  try{files=readdirSync(path.join(home,'agent-activity')).filter(file=>filePattern.test(file));}catch{return result;}
  for(const file of files){try{
    const target=path.join(home,'agent-activity',file),stat=lstatSync(target);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)continue;
    const record=JSON.parse(readFileSync(target,'utf8'));
    if(record.schema!==1||record.id+'.json'!==file||!Number.isSafeInteger(record.pid)||record.pid<=0||record.pid>2147483647||!Number.isFinite(record.updated_at)||record.updated_at>time+1000||record.updated_at<time-2*86400000)continue;
    const counts=['calls','failed','deferred','duration_ms'];
    if(counts.some(key=>!Number.isFinite(record[key])||record[key]<0))continue;
    if(!Array.isArray(record.pending)||!Array.isArray(record.buckets))continue;
    if(record.pending.some(item=>!item||typeof item.method!=='string'||!Number.isFinite(item.started_at)))continue;
    if(record.buckets.some(bin=>!bin||!Number.isFinite(bin.minute)||!Number.isFinite(bin.calls)||bin.calls<0))continue;
    if(record.day===today){
      for(const key of ['calls','failed','deferred','background','desktop','recovered','yielded']){
        const n=record[key];if(Number.isSafeInteger(n)&&n>=0)result[key]+=n;
      }
      duration+=record.duration_ms;
    }
    if(record.updated_at<minute-14*60000)continue;
    let volume=0;
    for(const bin of record.buckets??[]){const match=bins.find(value=>value.minute===bin.minute);if(match&&Number.isFinite(bin.calls)&&bin.calls>=0){match.calls+=bin.calls;volume+=bin.calls;}}
    const live=time-record.updated_at<=90000&&isAlive(record.pid);
    const current=live?record.pending.filter(p=>p.started_at<=time&&p.started_at>=time-90000):[];
    const pending=current.filter(p=>allowed.has(p.method));
    const wait=current.find(p=>waits.has(p.method))?.method;
    const working=pending.length>0,waiting=!working&&!!wait;
    const last=record.last;
    const validLast=last&&allowed.has(last.method)&&outcomes.has(last.outcome)&&Number.isFinite(last.at)&&last.at<=time+1000&&last.at>=minute-14*60000;
    const session={id:record.id,name:cleanName(record.name),interface:cleanTransport(record.interface),
      working,waiting,pending:pending.length,method:pending[0]?.method??wait??'',last_seen:record.updated_at,
      calls_15m:volume,last_method:validLast?last.method:'',outcome:validLast?last.outcome:'',last_completed:validLast?last.at:null};
    if(volume)result.history.push(session);
    if(!live||(!working&&!waiting&&time-record.updated_at>60000))continue;
    if(working)result.working++;else if(waiting)result.waiting++;else result.recent++;
    result.clients.push(session);
  }catch{/* Ignore a corrupt or interrupted optional counter file. */}}
  result.history.sort((a,b)=>b.last_seen-a.last_seen);
  result.history=result.history.slice(0,50);
  result.successful=Math.max(0,result.calls-result.failed-result.deferred);
  result.average_ms=result.calls?duration/result.calls:0;
  result.clients.sort((a,b)=>Number(b.working)-Number(a.working)||b.last_seen-a.last_seen||a.id.localeCompare(b.id));
  return result;
}
