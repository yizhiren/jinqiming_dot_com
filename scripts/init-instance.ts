#!/usr/bin/env tsx
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  parseCsvList,
  writeInstanceScaffold,
  type InitAnswers,
} from '../server/src/initInstance.js';

function createPrompter() {
  if (input.isTTY) {
    const rl = readline.createInterface({ input, output });
    return {
      ask: async (label: string, fallback = ''): Promise<string> => {
        const suffix = fallback ? ` [${fallback}]` : '';
        const answer = (await rl.question(`? ${label}${suffix}: `)).trim();
        return answer || fallback;
      },
      close: () => rl.close(),
    };
  }

  let queued: string[] | null = null;
  let index = 0;
  const readAllStdin = async (): Promise<string[]> => {
    const chunks: Buffer[] = [];
    for await (const chunk of input) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf-8').split(/\r?\n/);
  };

  return {
    ask: async (label: string, fallback = ''): Promise<string> => {
      if (queued === null) queued = await readAllStdin();
      const raw = (queued[index++] ?? '').trim();
      const chosen = raw || fallback;
      output.write(`? ${label}: ${chosen}\n`);
      return chosen;
    },
    close: () => {},
  };
}

async function main() {
  const forceFlag = process.argv.includes('--force');
  const prompter = createPrompter();

  console.log('\n=== Personal Digital Twin Home · 实例初始化向导 ===');
  console.log('生成的所有文件（instance/ 与 .env）均已被 .gitignore 忽略，不会上传到公开仓库。\n');

  try {
    const domain = await prompter.ask('你的站点域名', 'example.com');
    const name = await prompter.ask('你的姓名或昵称', 'Alex');
    const handle = await prompter.ask('英文 Handle（用于终端路径 ~/chat/<handle>）', 'alex');
    const monogram = (
      await prompter.ask('2 字符图标缩写（如 AX）', handle.slice(0, 2).toUpperCase())
    ).slice(0, 3);
    const rolesRaw = await prompter.ask('身份标签（逗号分隔）', 'Software Architect, Builder');
    const bio = await prompter.ask(
      '一句话自我简介',
      '热爱系统架构与 AI 应用，这里住着我的数字分身，欢迎开聊。'
    );
    const blogUrl = await prompter.ask('个人博客地址（可选，留空跳过）', '');
    const githubUrl = await prompter.ask('GitHub 主页（可选，留空跳过）', '');
    const projectUrl = await prompter.ask('代表作品/AI 应用地址（可选，留空跳过）', '');
    const projectLabel = projectUrl ? await prompter.ask('代表作品名称', 'Featured Project') : '';

    const factSitesRaw = await prompter.ask(
      '自动同步为 fact 记忆的网站 URL（多个用英文逗号分隔，留空跳过）',
      blogUrl
    );

    const llmBaseUrl = await prompter.ask(
      '大模型 OpenAI 兼容 Base URL',
      'https://dashscope.aliyuncs.com/compatible-mode/v1'
    );
    const llmModel = await prompter.ask('对话模型名', 'deepseek-v4.1-flash-1017');
    const llmApiKey = await prompter.ask('API Key（可留空先体验 Demo 模式）', '');

    let overwrite = forceFlag;
    if (!overwrite) {
      const confirmOverwrite = await prompter.ask(
        '若本地已存在 instance/ 或 .env，是否覆盖？(y/N)',
        'N'
      );
      overwrite = confirmOverwrite.toLowerCase() === 'y';
    }

    const answers: InitAnswers = {
      domain,
      name,
      handle,
      monogram,
      roles: parseCsvList(rolesRaw),
      bio,
      blogUrl,
      githubUrl,
      projectLabel,
      projectUrl,
      llmBaseUrl,
      llmModel,
      llmApiKey,
      factSiteUrls: parseCsvList(factSitesRaw),
    };

    const result = writeInstanceScaffold(process.cwd(), answers, overwrite);
    console.log('\n初始化完成：');
    if (result.written.length > 0) {
      console.log(`  已写入: ${result.written.join(', ')}`);
    }
    if (result.skipped.length > 0) {
      console.log(`  已跳过（文件已存在）: ${result.skipped.join(', ')}`);
    }

    console.log('\n下一步：');
    console.log('  1. 本地开发：终端 1 运行 `npm run dev:server`，终端 2 运行 `npm run dev:web`');
    console.log('  2. Docker 部署：运行 `docker compose up -d --build`（默认监听 8088 端口）');
    console.log('  3. 定制个人闲聊 LoRA（可选）：参考 docs/LORA_GUIDE.md\n');
  } finally {
    prompter.close();
  }
}

main().catch((err) => {
  console.error('初始化中断:', err instanceof Error ? err.message : err);
  process.exit(1);
});
