import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {browserHostStatus,installBrowserHost} from '../scripts/browser-install.mjs';
import {browserBridgeStatus} from './browser/client.mjs';
import {connectClaude,desktopConnection} from './claude-connect.mjs';
import {connectionCommand} from '../scripts/config.mjs';
import {updateExistingSkill} from './skill-guidance.mjs';

const server='opensky-computer-use';
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exec=promisify(execFile);
const exists=p=>{try {fs.lstatSync(p);return true;} catch(e){if(e.code==='ENOENT')return false;throw e;}};
const safeFile=p=>{const x=fs.lstatSync(p);return x.isFile()&&x.uid===process.getuid()&&x.size<8_000_000;};
const same=(v,c)=>plain(v)&&v.command===c.command&&JSON.stringify(v.args??[])===JSON.stringify(c.args)&&!v.url;
// CLI login and MCP discovery are independent. Never return account metadata.
async function loginState(run,command,args,field,home,env){
  let output;
  try{output=(await run(command,args,{cwd:home,env,timeout:5000,maxBuffer:65536})).stdout;}
  catch(error){output=error.stdout;}
  try{
    const signedIn=JSON.parse(output)[field];
    if(typeof signedIn==='boolean')return signedIn?'signed_in':'sign_in_needed';
  }catch{}
  return 'unknown';
}
function verifyExisting(entry,connection) {
  if(entry?.enabled===false||entry?.disabled===true)return 'disabled_preserved';
  return same(entry,connection)?'configured':'conflict_preserved';
}
function addEntry(file,field,connection,{runtime,dryRun,kind}) {
  const has=exists(file);
  if(has&&!safeFile(file))return 'review_file';
  const original=has?fs.readFileSync(file,'utf8'):null;
  // JSONC, duplicate keys and malformed values are left for the owner's editor.
  let obj;
  try { obj=JSON.parse(original??'{}'); } catch { return 'review_file'; }
  if(!plain(obj)||(Object.hasOwn(obj,field)&&!plain(obj[field])))return 'review_file';
  const map=obj[field]??{};
  if(Object.hasOwn(map,server)){
    const old=map[server];
    if(kind==='opencode'&&old?.enabled!==false)
      return old?.type==='local'&&JSON.stringify(old.command)===JSON.stringify([connection.command,...connection.args])?'configured':'conflict_preserved';
    return verifyExisting(old,connection);
  }
  if(Object.entries(map).some(([k,e])=>/^opensky([_-]|$)/i.test(k)||same(e,connection)||e?.command?.[0]===connection.command))return 'alias_preserved';
  if(dryRun)return 'would_connect';
  const entry=kind==='opencode'?{type:'local',command:[connection.command,...connection.args]}:
    kind==='cursor'?{type:'stdio',...connection}:connection;
  const json=original??'{}';
  // Insert into the existing container without serializing unrelated preferences
  // or rewriting large numbers. Locate only a top-level key, skipping strings.
  const tokens=Array.from(json.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]:]/g));
  let depth=0,at,duplicates=0;
  for(const [i,m] of tokens.entries()){
    const token=m[0];
    if(token==='{'||token==='[')depth++;
    else if(token==='}'||token===']')depth--;
    else if(depth===1&&token[0]==='"'&&tokens[i+1]?.[0]===':'&&JSON.parse(token)===field){
      at=tokens[i+2].index;duplicates++;
    }
  }
  if(duplicates>1)return 'review_file';
  const target=at===undefined?obj:map, start=(at??json.indexOf('{'))+1;
  const fragment=at===undefined?{[field]:{[server]:entry}}:{[server]:entry};
  const member=JSON.stringify(fragment,null,2).slice(1,-2);
  const next=json.slice(0,start)+member+(Object.keys(target).length?',':'')+json.slice(start)+(has?'':'\n');
  if(JSON.stringify(JSON.parse(next)[field][server])!==JSON.stringify(entry))throw Error('Configuration validation failed.');
  const parent=path.dirname(file);
  fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const temp=path.join(parent,'.opensky-'+randomUUID());
  try {
    fs.writeFileSync(temp,next,{mode:0o600,flag:'wx'});
    if(has){
      const directory=path.join(runtime,'client-backups');
      fs.mkdirSync(directory,{recursive:true,mode:0o700});
      const today=new Date().toLocaleDateString('sv-SE');
      fs.writeFileSync(path.join(directory,today+'-'+kind+'-'+randomUUID()+'.json'),original,{mode:0o600,flag:'wx'});
      if(!safeFile(file)||fs.readFileSync(file,'utf8')!==original)return 'changed_during_setup';
      fs.renameSync(temp,file);
    }else fs.linkSync(temp,file);
    return fs.readFileSync(file,'utf8')===next?'added':'changed_during_setup';
  }finally{fs.rmSync(temp,{force:true});}
}

export async function connectAgents({home=os.homedir(),runtime=process.env.OPENSKY_HOME||path.join(home,'.local/share/opensky'),
  env=process.env,applications=['/Applications',path.join(home,'Applications')],dryRun=false,skipChrome=false,skipClaude=false,
  skipDesktop=false,openDesktop=false,run=exec,connect=connectClaude,browser=browserBridgeStatus}={}){
  const join=(...s)=>path.join(home,...s);
  const app=name=>applications.some(p=>exists(path.join(p,name+'.app')));
  const bin=name=>[join('.local/bin'),...(env.PATH??'').split(':').filter(x=>path.isAbsolute(x))].map(dir=>path.join(dir,name))
    .find(f=>{try{fs.accessSync(f,fs.constants.X_OK);return fs.statSync(f).isFile();}catch{return false;}});
  const manifest=JSON.parse(fs.readFileSync(path.join(runtime,'.opensky-install.json'),'utf8'));
  if(manifest.product!==server||manifest.runtime!==runtime)throw Error('Run the OpenSky installer first.');
  const wrapper=manifest.launchers?.find(p=>path.basename(p)==='opensky-mcp');
  if(!wrapper)throw Error('Managed MCP launcher missing. Re-run setup.');
  const connection=connectionCommand({root:runtime,binDir:path.dirname(wrapper)});
  if(connection.command!==wrapper)throw Error('OpenSky launcher points elsewhere. Re-run the installer.');
  fs.accessSync(wrapper,fs.constants.X_OK);
  const clients=[];
  const add=(name,status,extra={})=>clients.push({name,status,...extra});
  const codex=bin('codex'),codexHome=env.CODEX_HOME||join('.codex');
  if(codex||app('Codex')||exists(path.join(codexHome,'config.toml'))){
    const file=path.join(codexHome,'config.toml');
    const result=async()=>{
      if(exists(file)&&!safeFile(file))return 'review_file';
      const prior=exists(file)?fs.readFileSync(file,'utf8'):'';
      if(!codex){
        if(prior)return 'cli_needed';
        if(dryRun)return 'would_connect';
        fs.mkdirSync(codexHome,{recursive:true,mode:0o700});
        fs.writeFileSync(file,'[mcp_servers.'+server+']\ncommand = '+JSON.stringify(wrapper)+'\n',{mode:0o600,flag:'wx'});
        return 'added';
      }
      const invoke=args=>run(codex,['mcp',...args],{cwd:home,env:{...env,CODEX_HOME:codexHome},timeout:15000});
      const check=async()=>{
        const cfg=JSON.parse((await invoke(['get',server,'--json'])).stdout);
        if(cfg.enabled===false)return 'disabled_preserved';
        return verifyExisting(cfg.transport,connection);
      };
      try{return await check();}catch(e){
        if(!/No MCP server named|No MCP server found/i.test(e.stderr??''))return 'review_file';
      }
      if(prior.includes('opensky-mcp')||prior.includes(server))return 'alias_preserved';
      if(dryRun)return 'would_connect';
      await invoke(['add',server,'--',wrapper]);
      return (await check())==='configured'?'added':'check_failed';
    };
    try{add('Codex',await result());}catch{add('Codex','check_failed');}
  }
  const cursorAgent=bin('cursor-agent');
  const entries=[
    ['T3 Code','t3',path.join(env.T3CODE_HOME||join('.t3'),'userdata/settings.json'),bin('t3')||app('T3 Code')||app('T3 Code (Beta)')],
    ['Cursor','cursor',join('.cursor/mcp.json'),cursorAgent||bin('cursor')||app('Cursor')],
    ['Antigravity','antigravity',join('.gemini/config/mcp_config.json'),bin('agy')||app('Antigravity')],
    ['Gemini CLI','gemini',join('.gemini/settings.json'),bin('gemini')],
    ['OpenCode','opencode',env.OPENCODE_CONFIG||path.join(env.XDG_CONFIG_HOME||join('.config'),'opencode/opencode.json'),bin('opencode')]
  ];
  for(const [name,kind,file,present] of entries){
    try{
      if(!present&&(!exists(file)||kind==='gemini'))continue;
      if(!path.isAbsolute(file)||kind==='opencode'&&(file.endsWith('.jsonc')||exists(file+'c')||env.OPENCODE_CONFIG_CONTENT)){add(name,'review_file');continue;}
      if(kind==='antigravity'&&!exists(file)&&exists(join('.gemini/antigravity/mcp_config.json'))){add(name,'review_legacy');continue;}
      const status=addEntry(file,kind==='opencode'?'mcp':'mcpServers',connection,{runtime,dryRun,kind});
      const extra={};
      if(kind==='cursor'&&cursorAgent&&!dryRun&&['added','configured'].includes(status))
        extra.login=await loginState(run,cursorAgent,['status','--format','json'],'isAuthenticated',home,env);
      add(name,status,extra);
    }catch{add(name,'check_failed');}
  }
  const enabled=name=>clients.some(c=>c.name===name&&['added','configured','would_connect'].includes(c.status));
  const directories=new Set();
  if(enabled('Codex'))directories.add(path.join(codexHome,'skills'));
  if(enabled('Cursor'))directories.add(join('.cursor/skills'));
  if(enabled('Antigravity')||enabled('Gemini CLI'))directories.add(join('.gemini/config/skills'));
  if(['OpenCode','T3 Code','Codex','Cursor'].some(enabled))directories.add(join('.agents/skills'));
  const guidance=[];
  for(const dir of directories){
    try{guidance.push(updateExistingSkill(dir,runtime,{dryRun}));}
    catch{guidance.push('preserved');}
  }
  const desktop=!skipDesktop&&app('Claude'),code=bin('claude');
  if(!skipClaude&&(code||desktop)){
    try{
      if(dryRun){
        if(code)add('Claude Code','would_check');
        if(desktop){const d=desktopConnection(home,runtime);add('Claude Desktop',d.status==='enabled'?'enabled':'would_check');}
      }else{
        const c=await connect({runtime,home,desktopAvailable:desktop,skipDesktop:!desktop,openDesktop});
        if(code){
          const login=await loginState(run,code,['auth','status','--json'],'loggedIn',home,env);
          add('Claude Code',c.claudeCode.status,{login});
        }
        if(desktop)add('Claude Desktop',c.desktop.status,c.desktop.bundle?{bundle:c.desktop.bundle}:{});
      }
    }catch{add('Claude','check_failed');}
  }
  if(!skipChrome&&(app('Google Chrome')||exists(join('Library/Application Support/Google/Chrome')))){
    const options={runtime,home:runtime,manifestDir:join('Library/Application Support/Google/Chrome/NativeMessagingHosts')};
    try{
      let state=browserHostStatus(options);
      if(!state.native_host_registered&&!dryRun){
        if(exists(state.manifest))throw Error('Conflicting host');
        state=installBrowserHost(options);
      }
      const info=state.native_host_registered?await browser():{};
      add('Chrome',info.paused?'paused':info.connected?'connected':state.native_host_registered?'waiting_for_extension':'would_register',{folder:state.extension_path});
    }catch{add('Chrome','review_host');}
  }
  return {dryRun,clients,guidance,launcher:wrapper,ok:!clients.some(c=>/review_file|review_host|conflict_preserved|check_failed|connection_failed|changed_during_setup|setup_failed/.test(c.status))};
}

export async function guideChrome({folder,open=(...args)=>exec('/usr/bin/open',args),status=browserBridgeStatus,
  log=console.log,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),timeout=120000}){
  const current=await status();
  if(current.paused||current.connected)return current.paused?'paused':'connected';
  log('Chrome  ·  Enable Developer mode, choose Load unpacked and select the revealed browser-extension folder.');
  log('Review debugger, tabs and native messaging access. Waiting for Chrome to connect…');
  await open('-a','Google Chrome','chrome://extensions/');
  await open('-R',folder);
  const until=now()+timeout;
  while(now()<until){
    await sleep(1000);const check=await status();
    if(check.paused)return 'paused';
    if(check.connected)return 'connected';
  }
  return 'waiting_for_extension';
}

export function printConnections(report,log=console.log){
  log(report.dryRun?'OpenSky  /  Preview only':'OpenSky  /  Connections');
  const labels={added:'Added · start a new agent session',configured:'Already configured',enabled:'Enabled',connected:'Connected',
    review_required:'Open the extension to finish',waiting_for_extension:'One Chrome review left',paused:'Paused · left unchanged',
    review_file:'Check the existing configuration · file preserved',review_host:'Check existing Chrome host · preserved',
    disabled_preserved:'Disabled · left unchanged',conflict_preserved:'Existing server points elsewhere · preserved',
    alias_preserved:'Other registration found · preserved',cli_needed:'Use opensky config codex to merge with existing settings'};
  for(const x of report.clients){
    log('  '+x.name.padEnd(18)+(labels[x.status]||x.status.replaceAll('_',' ')));
    if(x.login==='sign_in_needed')log(x.name==='Cursor'
      ?'    Cursor CLI is signed out. Run cursor-agent login for CLI sessions. The editor has its own login.'
      :'    Claude Code is signed out. Run claude auth login to start a session.');
    if(x.name==='Cursor'&&x.login==='signed_in')
      log('    If Cursor CLI rejects browser_status, review project permissions with opensky config cursor-browser.');
    if(x.bundle)log('    '+x.bundle);
    if(x.folder&&x.status==='waiting_for_extension')log('    '+x.folder);
  }
  const updates=report.guidance?.filter(v=>v==='updated'||v==='would_update').length;
  if(updates)log('  Existing OpenSky skills '+(report.dryRun?'to refresh':'refreshed')+' · '+updates);
  if(report.clients.length)log('MCP readiness checks the tool connection. Each agent manages its own login and permissions.');
  if(!report.clients.length)log('No supported clients detected. Run opensky connect all after installing your agent.');
  log('Other MCP clients can use '+report.launcher);
}
