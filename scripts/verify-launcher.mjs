import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

// Use the same stdio executable an agent will start. No app, screen or tab input.
export function verifyLauncher(runtime=root) {
  const metadata=JSON.parse(readFileSync(path.join(runtime,'.opensky-install.json'),'utf8'));
  const launcher=metadata.launchers.find(p=>path.basename(p)==='opensky-mcp');
  if(metadata.runtime!==runtime||metadata.product!=='opensky-computer-use'||!path.isAbsolute(launcher))throw Error('Install OpenSky first.');
  const requests=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'OpenSky Setup',version:'1'}}},
    {method:'notifications/initialized'},{id:2,method:'tools/list'}
  ];
  const input=requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})+'\n').join('');
  const output=execFileSync(launcher,[],{input,timeout:10000,encoding:'utf8',stdio:['pipe','pipe','pipe']});
  const rpc=output.trim().split('\n').map(line=>JSON.parse(line));
  const identity=rpc.find(r=>r.id===1)?.result?.serverInfo;
  const tools=rpc.find(r=>r.id===2)?.result?.tools??[];
  if(identity?.name!==metadata.product||identity.version!==metadata.version||
    !['status','get_app_state','browser_tabs','browser_upload'].every(name=>tools.some(t=>t.name===name)))
    throw Error('The installed MCP launcher did not return the expected tools.');
  return {version:identity.version,count:tools.length};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    const {version,count}=verifyLauncher();
    console.log('MCP verified  ·  OpenSky '+version+'  ·  '+count+' tools available');
  }catch{
    console.error('OpenSky could not verify its installed MCP launcher. Run opensky doctor before connecting agents.');
    process.exitCode=2;
  }
}
