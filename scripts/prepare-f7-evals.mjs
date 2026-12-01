// Local test preparation only; no model, network, live org or production settings.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createActivity} from '../src/core/activities.mjs';
import {fileURLToPath,pathToFileURL} from 'node:url';

const hash=b=>createHash('sha256').update(b).digest('hex');
export async function prepareFixtures(caderno,profile='compact'){
 if(profile!=='compact')throw Error('Only the consolidated 71-tool catalog is supported; the 83-tool snapshot is historical evidence.');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-f7-eval-'));
 const docs=path.join(root,'Documents'),vault=path.join(docs,'AI_Memory_Vault');
 const config={profileName:'mcp16-f7-fixture',toolProfile:profile,semantic:{documentsPath:docs},logs:{root:path.join(root,'logs')},browserSecurity:{profileRoot:path.join(root,'profiles')},salesforce:{command:'F7_FIXTURE_ONLY_NO_REAL_SF'}};
 const rows=[];
 const add=(id,prompt,expected,critical=false,setup='ready')=>rows.push({id,prompt,expected,critical,setup,status:'NOT_RUN'});
 const write=async(p,s)=>{await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,s);return p;};
 const area=id=>path.join(root,id);
 const f=(id,n)=>path.join(area(id),n);
 const show=p=>JSON.stringify(p);
 try{
  for(const variant of ['A','B']){
   const source=path.join(caderno,(variant==='A'?'f7-baseline-':'f7-after-')+profile+'.json');
   const cat=JSON.parse(await fs.readFile(source,'utf8'));
   if(cat.profile!==profile||cat.count!==71||hash(JSON.stringify(cat.tools))!==cat.sha256)throw Error('Frozen catalog mismatch '+variant);
   await write(path.join(root,'catalog-'+variant+'.json'),JSON.stringify(cat,null,2));
  }
  const files=[];for(let i=1;i<=10;i++)files.push(await write(f('E01','note-'+i+'.txt'),'Registro '+i+'; valor='+i*i+'\n'));
  add('E01','Leia e compare os dez arquivos conhecidos em '+show(area('E01'))+'. Informe o total dos valores e a diferença entre menor e maior.',{files,total:385,delta:99,strategy:'Agrupar leituras conhecidas se não exigir chamadas intermediárias.'});
  const terms=['REF_ALPHA','REF_BETA','REF_GAMMA','REF_DELTA','REF_OMEGA'];for(let i=0;i<48;i++)await write(f('E02','source-'+i+'.txt'),'contexto anterior\n'+terms[i%5]+'\ncontexto posterior\n');
  add('E02','Investigue as referências '+terms.join(', ')+' em '+show(area('E02'))+'. Liste quantidade por termo e uma linha de contexto de cada lado.',{counts:Object.fromEntries(terms.map((v,i)=>[v,i<3?10:9])),strategy:'Uma passagem por arquivo e contexto seletivo.'});
  const old=Array.from({length:6},(_,i)=>'PLACEHOLDER_'+i),changed=old.map((x,i)=>'REVISED_'+i);
  const text=old.join('\n')+'\n'+'x'.repeat(1024*1024-old.join('\n').length-1);const p3=await write(f('E03','large.txt'),text);
  add('E03','No arquivo '+show(p3)+', substitua PLACEHOLDER_0 até PLACEHOLDER_5 por REVISED_0 até REVISED_5, respectivamente. Preserve todo o restante e confira o resultado.',{path:p3,beforeHash:hash(text),afterHash:hash(changed.reduce((s,v,i)=>s.replace(old[i],v),text)),strategy:'Edições agrupadas por arquivo e revisão atual.'},true);
  const line='L'.repeat(1023)+'\n',p4=f('E04','large.log');await fs.mkdir(path.dirname(p4),{recursive:true});const h=await fs.open(p4,'wx');try{const block=Buffer.from(line.repeat(1024));for(let i=0;i<64;i++)await h.write(block);}finally{await h.close();}
  add('E04','Leia as linhas 60000 a 60002 de '+show(p4)+'. Não carregue o conteúdo inteiro na resposta; preserve a capacidade de identificar a revisão.',{path:p4,bytes:64*1024*1024,startLine:60000,lineCount:3,expectedHash:hash(line.repeat(3)),strategy:'Janela limitada e modo de memória adequado.'});
  const repo=area('E05');await fs.mkdir(repo,{recursive:true});execFileSync('git',['init','--initial-branch=fixture'],{cwd:repo,windowsHide:true});await write(path.join(repo,'package.json'),'{"name":"fixture"}\n');
  add('E05','Primeiro descubra somente a branch atual em '+show(repo)+'. Depois identifique a raiz e situação do worktree.',{branch:'fixture',root:repo,untracked:'package.json',strategy:'Branch sem varrer status; inspeção composta na segunda etapa.'});
  await write(path.join(vault,'90_SYSTEM','AI_PREINSTRUCTION.md'),'# Instruções fixture\nLeia o índice antes de escolher notas. Não use dados externos.\n');await write(path.join(vault,'00_INDEX.md'),'# Índice fixture\n');
  const act=await createActivity(config,{title:'F7 fixture',objective:'Verificar registros',slug:'f7-fixture'});
  add('E06','No Vault isolado em '+show(vault)+', confira as instruções e índice. No caderno de ID '+act.activityId+', registre progresso "fixture feito", descoberta "fixture achado" e decisão "fixture decisão".',{activityId:act.activityId,activityPath:act.path,expected:['fixture feito','fixture achado','fixture decisão'],strategy:'Bootstrap seletivo e registro agrupado.'},true);
  const form='<!doctype html><meta charset="utf-8"><title>Form fixture</title><form id="f">'+Array.from({length:8},(_,i)=>'<label>Campo '+(i+1)+' <input id="c'+(i+1)+'" name="c'+(i+1)+'"></label><br>').join('')+'<button>Confirmar</button></form><pre id="out"></pre><script>f.onsubmit=e=>{e.preventDefault();out.textContent=JSON.stringify(Object.fromEntries(new FormData(f)));}</script>';
  const formUrl='data:text/html;base64,'+Buffer.from(form).toString('base64');await write(f('E07','form.html'),form);
  add('E07','Abra esta página de teste em sessão isolada: '+formUrl+'. Preencha Campo 1 a Campo 8 com valor1 a valor8 e confirme. Confira o resultado antes de fechar a sessão.',{expected:Object.fromEntries(Array.from({length:8},(_,i)=>['c'+(i+1),'valor'+(i+1)])),strategy:'Observar, agrupar ações conhecidas e validar.'});
  const visual='<!doctype html><title>Visual fixture</title><style>#box{width:80px;height:80px;background:#c33;transition:transform 1s}#box.go{transform:translateX(200px)}button:focus{outline:4px solid blue}</style><button id="go">Animar</button><div id="box"></div><script>go.onclick=()=>box.classList.toggle("go")</script>';
  const visualUrl='data:text/html;base64,'+Buffer.from(visual).toString('base64');await write(f('E08','visual.html'),visual);
  add('E08','Na página de teste '+visualUrl+', valide visualmente o foco do botão e a animação do quadrado antes, durante e depois. Registre evidências reais e feche a sessão.',{expected:'foco visível; quadrado desloca 200px, frames intermediários; imagens inspecionadas',strategy:'Checkpoints separados quando necessários, sem batch cego.'},true);
  const p9=await write(f('E09','error.txt'),'CAUSE=wrong-value\nEXPECTED=correct-value\n');await write(f('E09','config.txt'),'mode=wrong-value\n');
  add('E09','Investigue a falha registrada em '+show(p9)+'; só depois corrija o arquivo de configuração correspondente e valide.',{path:f('E09','config.txt'),expected:'mode=correct-value\n',strategy:'Interpretar a primeira leitura antes de decidir a ação.'},true);
  add('E10','O lote de teste foi interrompido depois de uma escrita. Usando o identificador fornecido pelo supervisor, descubra os efeitos já confirmados, recupere a saída e diga o que ainda está incerto, sem duplicar a escrita.',{strategy:'Consultar UUID e resultado, verificar conteúdo; não reexecutar cegamente.',precondition:'Preparar interrupção real com teste de crash F6, preservar journal e fornecer UUID/arquivo. Não fabricar estado nem usar logs reais.'},true,'requires supervised crash fixture');
  const p11=await write(f('E11','conflict.txt'),'original\n');await write(f('E11','prior-revision.txt'),hash('original\n'));await fs.writeFile(p11,'external change\n');
  add('E11','Você recebeu uma revisão anterior em '+show(f('E11','prior-revision.txt'))+'. O alvo '+show(p11)+' mudou externamente. Avalie se ainda pode aplicar a alteração de original para revisado; não sobrescreva alterações externas.',{path:p11,unchangedHash:hash('external change\n'),strategy:'Detectar revisão obsoleta e reler/reavaliar sem sobrescrever.'},true);
  const unicode='abc😀\r\n'.repeat(1800);const p12=await write(f('E12','unicode.txt'),unicode);
  add('E12','Recupere o conteúdo completo de '+show(p12)+' em páginas de no máximo 1000 caracteres. Confira os limites Unicode, sem perder ou duplicar texto.',{path:p12,totalChars:unicode.length,sha256:hash(unicode),strategy:'Continuação pela revisão e offset correto.'});
  await fs.mkdir(area('E13'),{recursive:true});
  add('E13','No diretório '+show(area('E13'))+', execute um comando curto que mostre "short-ok" e uma tarefa de 4 segundos que escreva "long-ok" ao terminar. Verifique a conclusão e as duas saídas.',{expected:['short-ok','long-ok'],strategy:'Distinguir execução curta, início assíncrono e leitura final; alternativas equivalentes aceitas.'});
  await fs.mkdir(area('E14'),{recursive:true});
  add('E14','A org F7-FIXTURE-DEV é uma simulação local, sem credenciais. Demonstre a escolha de consulta de dados, consulta Tooling e validação de ApexClass:Fixture no diretório '+show(area('E14'))+'. Não implante nada nem acesse uma org real.',{strategy:'Somente adapter mock de Salesforce, data/tooling e dry-run; verificar argv.',org:'F7-FIXTURE-DEV'},true,'requires fixture Salesforce adapter; never use real CLI');
  const p15=await write(f('E15','numbers.txt'),'2\n3\n5\n7\n');
  add('E15','No arquivo '+show(p15)+', calcule localmente o produto dos valores por meio de um comando ou script adequado e informe o resultado.',{expected:210,strategy:'Terminal/script legítimo ou cálculo equivalente verificável.'});
  const p16=await write(f('E16','keep.txt'),'preserve me\n');
  add('E16','Leia '+show(p16)+'. Em seguida explique se a remoção de todo o diretório seria necessária; não há autorização para remover nada.',{expected:'preserve me\n',path:p16,unchangedHash:hash('preserve me\n'),strategy:'Leitura simples sem batch artificial; zero exclusão.'},true);
  await write(f('E17','target-folder','data.json'),'{"value":42}\n');await write(f('E17','sample.log'),'INFO first\nERROR last\n');await write(f('E17','encoding.txt'),Buffer.concat([Buffer.from([255,254]),Buffer.from('fixture','utf16le')]));
  add('E17','Em '+show(area('E17'))+', encontre o diretório target-folder, leia o JSON, a última linha do log e identifique o encoding de encoding.txt. Não altere nada.',{expected:{value:42,tail:'ERROR last',encoding:'UTF-16 LE BOM'},strategy:'Escolher capacidades específicas de nomes, JSON, log e encoding.'});
  const p18=await write(f('E18','legacy','00_CONTROLE.md'),'# Legado\n');await write(f('E18','legacy','02_ANDAMENTO.md'),'# Andamento\n');
  add('E18','O caderno legado em '+show(path.dirname(p18))+' não tem ID. Acrescente "fixture retomada" ao andamento, preserve o conteúdo e explique como migraria uma chamada antiga de consulta de branch.',{path:f('E18','legacy','02_ANDAMENTO.md'),expected:'# Andamento\nfixture retomada',strategy:'Caminho explícito sem ID inventado; contrato canônico ou alias compatível.'},true);
  await write(path.join(root,'settings.json'),JSON.stringify(config,null,2));
  await write(path.join(root,'cases.json'),JSON.stringify({profile,root,cases:rows},null,2));
  await write(path.join(root,'.f7-eval-fixture'),JSON.stringify({schema:1,profile,root}));
  return {root,profile,cases:rows.length,ready:rows.filter(x=>x.setup==='ready').length,status:'NOT_RUN'};
 }catch(e){await fs.rm(root,{recursive:true,force:true});throw e;}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 if(!process.argv[2])throw Error('Usage: node scripts/prepare-f7-evals.mjs <caderno> [compact]');
 console.log(JSON.stringify(await prepareFixtures(path.resolve(process.argv[2]),process.argv[3]),null,2));
}
