// Test-only STDIO catalog replay for controlled A/B. Not the production server.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {registerAllTools} from '../src/tools/index.mjs';
import {loadConfig} from '../src/core/config.mjs';
import {closeAllBrowserSessions} from '../src/core/browserStore.mjs';
import {stopTemporaryPrograms} from '../src/core/semantic.mjs';
import {shutdownTemporaryExecutions} from '../src/core/processStore.mjs';
import {closeScreenshotPools} from '../src/core/screenshotPool.mjs';
import {closeDiagnosticLog} from '../src/core/logger.mjs';
const [inputRoot,variant]=process.argv.slice(2);
if(!inputRoot||!['A','B'].includes(variant))throw Error('Usage: node scripts/f7-eval-catalog.mjs <fixture-root> A|B');
const root=await fs.realpath(inputRoot),tmp=await fs.realpath(os.tmpdir());
assert.equal(path.dirname(root).toLowerCase(),tmp.toLowerCase());assert.match(path.basename(root),/^mcp16-f7-eval-/);
const marker=JSON.parse(await fs.readFile(path.join(root,'.f7-eval-fixture'),'utf8'));
assert.equal(marker.schema,1);assert.equal(path.resolve(marker.root).toLowerCase(),root.toLowerCase());
const catalog=JSON.parse(await fs.readFile(path.join(root,'catalog-'+variant+'.json'),'utf8'));
assert.equal(marker.profile,'compact');assert.equal(catalog.profile,marker.profile);
assert.equal(createHash('sha256').update(JSON.stringify(catalog.tools)).digest('hex'),catalog.sha256);
process.env.MCP_SETTINGS_PATH=path.join(root,'settings.json');
const config=await loadConfig();
assert.equal(config.profileName,'mcp16-f7-fixture');assert.equal(config.toolProfile,marker.profile);
assert.equal(config.semantic.documentsPath,path.join(root,'Documents'));assert.equal(config.logs.root,path.join(root,'logs'));assert.equal(config.browserSecurity.profileRoot,path.join(root,'profiles'));
assert.equal(config.salesforce.command,'F7_FIXTURE_ONLY_NO_REAL_SF');
function normalize(v){
 if(Array.isArray(v))return v.map(normalize);
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>!(k==='description'&&typeof v[k]==='string')).map(k=>[k,normalize(v[k])]));
 return v;
}
const mock=async(command,args,options)=>{
 if(command!==config.salesforce.command)throw Error('Fixture refuses non-mock Salesforce commands');
 const target=args[args.indexOf('--target-org')+1],org='F7-FIXTURE-DEV';
 if(args.includes('--target-org')&&target!==org)throw Error('Fixture refuses non-fixture org');
 let result;
 if(args[0]==='org'&&args[1]==='list')result={nonScratchOrgs:[{alias:org,username:'fixture@example.invalid',connectedStatus:'Connected'}]};
 else if(args[0]==='org'&&args[1]==='display'&&target===org)result={alias:org,username:'fixture@example.invalid',instanceUrl:'https://fixture.invalid'};
 else if(args[0]==='data'&&args[1]==='query'&&target===org)result={records:[{Id:'F7-FIXTURE',Name:args.includes('--use-tooling-api')?'Tooling fixture':'Data fixture'}],totalSize:1,done:true};
 else if(args[0]==='project'&&args[1]==='deploy'&&args.includes('--dry-run')&&target===org)result={success:true,done:true,status:'Succeeded',id:'F7-MOCK-VALIDATION'};
 else throw Error('Fixture refuses deploy, retrieve, Apex execution and unsupported operations');
 await fs.appendFile(path.join(root,'sf-mock-trace.jsonl'),JSON.stringify({command,args,cwd:options?.cwd??null})+'\n');
 return {exitCode:0,stdout:JSON.stringify({status:0,result}),stderr:''};
};
const inner=new McpServer({name:'f7-fixture-engine',version:'1.6.0'});
registerAllTools(inner,{config,runProgram:mock});
const client=new Client({name:'f7-fixture-catalog-client',version:'1'});
const [a,b]=InMemoryTransport.createLinkedPair();
await inner.connect(a);await client.connect(b);
const actual=(await client.listTools()).tools;
assert.deepEqual(actual.map(t=>t.name),catalog.tools.map(t=>t.name));
for(const tool of catalog.tools){
 const schema=structuredClone(actual.find(t=>t.name===tool.name).inputSchema);
 // F8 adds one optional mode; the historical A/B catalog still advertises F7.
 if(tool.name==='read_file'&&!tool.inputSchema.properties.returnFormat&&schema.properties.returnFormat){
  const format=schema.properties.returnFormat;
  assert.deepEqual(format.enum,['text','json']);
  assert.equal(format.type,'string');
  assert.equal(format.default,undefined);
  assert.ok(!(schema.required||[]).includes('returnFormat'));
  delete schema.properties.returnFormat;
 }
 assert.deepEqual(normalize(tool.inputSchema),normalize(schema),tool.name);
}
const outer=new Server({name:'f7-fixture-eval',version:'1.6.0'},{capabilities:{tools:{}}});
outer.setRequestHandler(ListToolsRequestSchema,async()=>({tools:catalog.tools}));
outer.setRequestHandler(CallToolRequestSchema,async(req,extra)=>client.callTool(req.params,undefined,{signal:extra.signal}));
await outer.connect(new StdioServerTransport());
let closing=false;
async function close(){
 if(closing)return;closing=true;
 await Promise.allSettled([shutdownTemporaryExecutions(),stopTemporaryPrograms(),closeScreenshotPools(true),closeAllBrowserSessions()]);
 await client.close().catch(()=>{});await inner.close().catch(()=>{});await outer.close().catch(()=>{});await closeDiagnosticLog(config).catch(()=>{});
}
process.stdin.once('end',close);process.stdin.once('close',close);process.once('SIGINT',close);process.once('SIGTERM',close);
