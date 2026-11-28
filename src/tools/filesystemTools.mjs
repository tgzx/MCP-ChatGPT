import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { jsonResult, textResult } from "../core/result.mjs";
import { appendLog } from "../core/logger.mjs";
import { createHash } from "node:crypto";
import { normalizePath } from '../core/paths.mjs';

async function walkNames(root, pattern, results, options) {
  if (results.length >= options.maxResults) {
    return;
  }

  const entries = await fs.readdir(root, {
    withFileTypes: true
  });

  for (const entry of entries) {
    if (results.length >= options.maxResults) {
      break;
    }

    const fullPath = path.join(root, entry.name);

    if (entry.name.toLowerCase().includes(pattern.toLowerCase())) {
      results.push(fullPath);
    }

    if (entry.isDirectory()) {
      const skip = options.skipDirs.includes(entry.name);

      if (!skip) {
        await walkNames(fullPath, pattern, results, options).catch(() => {});
      }
    }
  }
}

export function registerFilesystemTools(server, context) {
  server.tool(
    "list_directory",
    "Lista arquivos e pastas de um caminho.",
    {
      targetPath: z.string().default(process.cwd())
    },
    async ({ targetPath }) => {
      const p = normalizePath(targetPath, context.config);
      const entries = await fs.readdir(p, { withFileTypes: true });

      const lines = entries
        .map(entry => `${entry.isDirectory() ? "[DIR]" : "[FILE]"} ${entry.name}`)
        .sort();

      return textResult(`Path: ${p}\n\n${lines.join("\n")}`);
    }
  );

  server.tool(
    "get_file_info",
    "Mostra metadados básicos de arquivo ou pasta.",
    {
      targetPath: z.string()
    },
    async ({ targetPath }) => {
      const p = normalizePath(targetPath, context.config);
      const stat = await fs.stat(p);

      return jsonResult({
        path: p,
        type: stat.isDirectory() ? "directory" : "file",
        size: stat.size,
        createdAt: stat.birthtime,
        modifiedAt: stat.mtime,
        accessedAt: stat.atime
      });
    }
  );

  server.tool(
    "create_directory",
    "Cria uma pasta recursivamente.",
    {
      targetPath: z.string()
    },
    async ({ targetPath }) => {
      const p = normalizePath(targetPath, context.config);

      await fs.mkdir(p, { recursive: true });

      await appendLog("create_directory", {
        targetPath: p
      });

      return textResult(`Pasta criada/confirmada: ${p}`);
    }
  );

  server.tool(
    "read_file",
    "Lê arquivo de texto; se parcial, use nextOffset e revision para continuar.",
    {
      targetPath: z.string(),
      maxChars: z.number().int().min(100).max(500000).default(120000),
      startOffset: z.number().int().min(0).optional(),
      startLine: z.number().int().min(1).optional(),
      lineCount: z.number().int().min(1).optional(),
      revision: z.string().optional()
    },
    async ({ targetPath, maxChars, startOffset, startLine, lineCount, revision }) => {
      const p = normalizePath(targetPath, context.config);
      const bytes = await fs.readFile(p);
      // Preserve existing UTF-8 behavior (including BOM); decode UTF-16 BOM explicitly.
      const content = bytes[0] === 255 && bytes[1] === 254
        ? bytes.subarray(2).toString("utf16le")
        : bytes[0] === 254 && bytes[1] === 255
          ? new TextDecoder("utf-16be").decode(bytes.subarray(2))
          : bytes.toString("utf8");
      const version = createHash("sha256").update(bytes).digest("hex");
      if (revision !== undefined && revision !== version) throw new Error("Arquivo alterado desde a leitura anterior; reinicie a leitura.");
      let from = startOffset ?? 0;
      if (startOffset === undefined && startLine !== undefined) {
        for (let line = 1; line < startLine; line++) {
          const newline = content.indexOf("\n", from);
          if (newline < 0) { from = content.length; break; }
          from = newline + 1;
        }
      }
      if (from > content.length) throw new Error("startOffset excede o tamanho do arquivo.");
      if (from > 0 && /[\uDC00-\uDFFF]/.test(content[from] || "") && /[\uD800-\uDBFF]/.test(content[from - 1])) throw new Error("startOffset divide um caractere Unicode.");
      let requestedEnd = content.length;
      if (lineCount !== undefined) {
        let cursor = from;
        for (let n = 0; n < lineCount; n++) {
          const newline = content.indexOf("\n", cursor);
          if (newline < 0) { cursor = content.length; break; }
          cursor = newline + 1;
        }
        requestedEnd = cursor;
      }
      let end = Math.min(requestedEnd, from + maxChars);
      if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1] || "") && /[\uDC00-\uDFFF]/.test(content[end])) end--;
      const result = textResult(content.slice(from, end));
      if (end < content.length || from > 0 || startLine !== undefined || startOffset !== undefined || lineCount !== undefined) {
        result.content.push({ type: "text", text: JSON.stringify({
          truncated: end < requestedEnd, hasMore: end < content.length,
          totalChars: content.length, returnedChars: end - from, startOffset: from, endOffset: end,
          nextOffset: end < content.length ? end : null, revision: version,
          offsetUnit: "UTF-16 code units",
          note: end < content.length ? "Leitura parcial. Para continuar, chame read_file com targetPath, nextOffset como startOffset e revision." : "Fim do arquivo."
        }) });
      }
      return result;
    }
  );

  server.tool(
    "write_file",
    "Cria ou sobrescreve arquivo de texto.",
    {
      targetPath: z.string(),
      content: z.string()
    },
    async ({ targetPath, content }) => {
      const p = normalizePath(targetPath, context.config);

      await fs.mkdir(path.dirname(p), {
        recursive: true
      });

      await fs.writeFile(p, content, "utf8");

      await appendLog("write_file", {
        targetPath: p,
        chars: content.length
      });

      return textResult(`Arquivo gravado: ${p}`);
    }
  );

  server.tool(
    "append_file",
    "Adiciona texto ao final de um arquivo.",
    {
      targetPath: z.string(),
      content: z.string()
    },
    async ({ targetPath, content }) => {
      const p = normalizePath(targetPath, context.config);

      await fs.mkdir(path.dirname(p), {
        recursive: true
      });

      await fs.appendFile(p, content, "utf8");

      await appendLog("append_file", {
        targetPath: p,
        chars: content.length
      });

      return textResult(`Texto adicionado: ${p}`);
    }
  );

  server.tool(
    "delete_path",
    "Remove arquivo ou pasta; recursive controla remoção de conteúdo interno.",
    {
      targetPath: z.string(),
      recursive: z.boolean().default(true)
    },
    async ({ targetPath, recursive }) => {
      const p = normalizePath(targetPath, context.config);

      const stat = await fs.stat(p);

      if (stat.isDirectory()) {
        if (recursive) await fs.rm(p, { recursive: true, force: false });
        else await fs.rmdir(p);
      } else {
        await fs.unlink(p);
      }

      await appendLog("delete_path", {
        targetPath: p,
        recursive
      });

      return textResult(`Removido: ${p}`);
    }
  );

  server.tool(
    "move_path",
    "Move ou renomeia arquivo/pasta.",
    {
      sourcePath: z.string(),
      destinationPath: z.string()
    },
    async ({ sourcePath, destinationPath }) => {
      const src = normalizePath(sourcePath, context.config);
      const dst = normalizePath(destinationPath, context.config);

      await fs.mkdir(path.dirname(dst), {
        recursive: true
      });

      await fs.rename(src, dst);

      await appendLog("move_path", {
        sourcePath: src,
        destinationPath: dst
      });

      return textResult(`Movido: ${src} -> ${dst}`);
    }
  );

  server.tool(
    "search_names",
    "Busca arquivos e pastas por nome.",
    {
      rootPath: z.string(),
      pattern: z.string(),
      maxResults: z.number().int().min(1).max(500).default(100)
    },
    async ({ rootPath, pattern, maxResults }) => {
      const root = normalizePath(rootPath, context.config);
      const results = [];

      await walkNames(root, pattern, results, {
        maxResults,
        skipDirs: context.config.search?.skipDirs || []
      });

      return textResult(results.join("\n") || "Nenhum resultado.");
    }
  );
}
