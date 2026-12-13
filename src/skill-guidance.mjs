import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Only migrate known stock sentences. Keep local policies and custom text.
const updates=[
  ['Start with `opensky doctor` or `opensky status`. These commands do not start the daemon.',
   'For a Chrome page, call the OpenSky MCP tool `browser_status` first. If connected and unpaused, go directly to `browser_tabs`, then `browser_snapshot`. Skip native checks, shell commands and duplicate readiness probes. For native app tasks use MCP `status`. Respect client approvals, explicit pauses and tab handoffs.\n\nOnly when MCP is unavailable, use the CLI. For native checks use `opensky doctor` or `opensky status`. These commands do not start the daemon.'],
  ['Run `opensky web status` to check the connection without opening Chrome or prompting.',
   'Prefer MCP `browser_status` for a passive connection check. Reuse the result for this task. The CLI equivalent when MCP is unavailable is `opensky web status`.'],
  ['Verify the loaded worker in `opensky web status`','Verify the loaded worker with MCP `browser_status`']
];
export function refreshGuidance(text){
  for(const [old,next] of updates)text=text.replace(old,next);
  return text;
}

export function updateExistingSkill(directory,runtime,{dryRun=false}={}){
  const file=path.join(directory,'opensky-computer-use','SKILL.md');
  if(!fs.existsSync(file))return 'absent';
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.uid!==process.getuid()||stat.size>500000||stat.nlink!==1||
    fs.realpathSync(path.dirname(file))!==fs.realpathSync(directory)+'/opensky-computer-use')return 'preserved';
  const original=fs.readFileSync(file,'utf8');
  if(!original.startsWith('---\nname: opensky-computer-use\n')||!original.includes('# OpenSky computer use'))return 'preserved';
  const updated=refreshGuidance(original);
  if(original===updated)return 'unchanged';
  if(dryRun)return 'would_update';
  const dir=path.join(runtime,'client-backups');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const id=randomUUID();
  const temporary=file+'.'+id;
  try{
    fs.writeFileSync(temporary,updated,{mode:stat.mode&0o700,flag:'wx'});
    if(fs.lstatSync(file).ino!==stat.ino||fs.readFileSync(file,'utf8')!==original)return 'preserved';
    fs.writeFileSync(path.join(dir,new Date().toLocaleDateString('sv-SE')+'-skill-'+id+'.md'),original,{flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
    return 'updated';
  }finally{fs.rmSync(temporary,{force:true});}
}
