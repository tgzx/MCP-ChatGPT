import { z } from 'zod';
import fs from 'node:fs/promises';
import { semanticTool, resolvePath, readText } from '../core/semantic.mjs';
import { appendActivity, activityFiles } from '../core/activities.mjs';
import { destination } from './vaultTools.mjs';

export function registerEvidenceTools(server, { config }) {
  const tool = (name, description, schema, fn) => semanticTool(server, name, description, schema, fn, ['read_file', 'append_file', 'ps']);
  const note = input => appendActivity(config, input, activityFiles.evidence, input.text);
  const noteSchema={...destination,title:z.string().min(1),text:z.string().min(1).max(100000)};
  const fileSchema={...destination,path:z.string(),reason:z.string().min(1)};
  const commandSchema={...destination,title:z.string().min(1),commandSummary:z.string(),exitCode:z.union([z.number(),z.string()]),stdoutExcerpt:z.string().max(100000).default(''),stderrExcerpt:z.string().max(100000).default('')};
  const testsSchema={...destination,title:z.string().min(1),tests:z.array(z.object({name:z.string(),status:z.enum(['passed','failed','skipped']),details:z.string().optional()})).min(1).max(500)};
  const handlers={
    note:input=>note({...input,text:`### ${input.title}\n\n${input.text}`}),
    file:async input=>{
      const p=await resolvePath(input.path);await fs.stat(p);
      return note({...input,text:`Arquivo: ${p}\nMotivo: ${input.reason}`});
    },
    command:input=>note({...input,text:`### ${input.title}\n\nResultado informado pelo chamador:\n\n${JSON.stringify({commandSummary:input.commandSummary,exitCode:input.exitCode,stdoutExcerpt:input.stdoutExcerpt,stderrExcerpt:input.stderrExcerpt},null,2)}`}),
    tests:async input=>{
      const summary=Object.fromEntries(['passed','failed','skipped'].map(s=>[s,input.tests.filter(t=>t.status===s).length]));
      const result=await note({...input,text:`### ${input.title}\n\n${JSON.stringify({summary,tests:input.tests},null,2)}`});
      return {...result,summary};
    }
  };
  tool('evidence_create_note','Alias legado de evidence_record record.type=note; registra nota.',noteSchema,handlers.note);
  tool('evidence_attach_file_reference','Alias legado de evidence_record record.type=file; referência sem copiar.',fileSchema,handlers.file);
  tool('evidence_capture_command_result','Alias legado de evidence_record record.type=command; registra resultado, não executa.',commandSchema,handlers.command);
  tool('evidence_summarize_test_run','Alias legado de evidence_record record.type=tests; consolida casos informados.',testsSchema,handlers.tests);
  const recordSchema=z.discriminatedUnion('type',[
    z.object({type:z.literal('note'),...noteSchema}),
    z.object({type:z.literal('file'),...fileSchema}),
    z.object({type:z.literal('command'),...commandSchema}),
    z.object({type:z.literal('tests'),...testsSchema})
  ]);
  tool('evidence_record','Registra evidências no caderno (IDs dentro de record): note, file, command ou tests. command/tests registram resultados fornecidos, não executam nem comprovam testes; file referencia sem copiar.',{record:recordSchema.describe('União por type: note (title/text), file (path/reason), command (title/commandSummary/exitCode), tests (title/tests); IDs reais dentro de record.')},input=>handlers[input.record.type](input.record));
  tool('log_tail_file', 'Lê as últimas linhas de um log de até 5 MiB.', { path: z.string(), lines: z.number().int().min(1).max(2000).default(100) }, async input => {
    const text = await readText(await resolvePath(input.path)); const lines = text.split(/\r?\n/);
    return { path: input.path, totalLines: lines.length, content: lines.slice(-input.lines).join('\n'), truncated: lines.length > input.lines };
  });
  tool('log_search', 'Busca texto literal em log com limite de resultados.', { path: z.string(), query: z.string().min(1), top: z.number().int().min(1).max(500).default(50) }, async input => {
    const text = await readText(await resolvePath(input.path));
    const matches = text.split(/\r?\n/).flatMap((line, i) => line.toLowerCase().includes(input.query.toLowerCase()) ? [{ line: i + 1, excerpt: line.slice(0, 500) }] : []);
    return { path: input.path, matches: matches.slice(0, input.top), truncated: matches.length > input.top };
  });
}