import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as service from './album/service.js';

const server = new McpServer({ name: 'album', version: '1.0.0' });
const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const fail = (message) => ({ content: [{ type: 'text', text: String(message) }], isError: true });

server.tool(
  'album_status',
  '查看零零的生活相册状态：是否启用、是否暂停、今天已生成几张、参考图是否就绪、模型与地域。',
  {},
  async () => text(service.status())
);

server.tool(
  'album_generate',
  '生成角色场景配图（书店整理书架/做饭/散步/看书等）。每日次数按相册配置；generationUnlimited=true 时不设每日次数上限。生成画面不作为现实经历。返回本地图片路径与记录 ID。',
  {
    scene: z.string().describe('场景描述。**用英文动漫标签写**（Danbooru 风格，逗号分隔，30 词以内），例如 "1girl, nude, lying on bed, white sheet, bedroom, morning light"。不要写中文长句：本地模型只吃 77 token，中文长句会被截断，场景画不出来。'),
    event: z.string().optional().describe('对应的生活事件，用于以后检索'),
    note: z.string().optional().describe('一句配文（可选，通常一句）'),
    composition: z.enum(['auto', 'food', 'chore', 'reading', 'portrait']).optional().describe('构图：做饭/家务/读书默认不露脸'),
    auto: z.boolean().optional().describe('兼容字段；次数按服务端相册配置，无限额时不限制次数'),
    eventId: z.string().optional().describe('已有生活事件ID；不提供时只建立计划，不会记成已完成')
  },
  async ({ scene, event, note, auto, composition, eventId }) => {
    try {
      const result = await service.generate({ scene, event, note, auto, composition, eventId });
      if (!result.ok) return fail(result.error);
      return text({ ok: true, id: result.record.id, path: result.record.path, referenceUsed: result.record.referenceUsed, model: result.record.model, composition: result.record.composition, eventId:result.record.eventId, assetId:result.record.assetId, assetError:result.record.assetError });
    } catch (error) {
      return fail('生成失败：' + (error?.message ?? error));
    }
  }
);

server.tool(
  'album_list',
  '列出最近生成过的相册图片（含时间、场景、文件路径）。用于“上次那张在哪”这类追问。',
  { limit: z.number().int().min(1).max(30).optional() },
  async ({ limit }) => text(service.list(limit ?? 10))
);

server.tool(
  'album_photo',
  '按 ID 取回一张相册图片的记录，并把图片本身返回给你看（如果文件还在）。',
  { id: z.string() },
  async ({ id }) => {
    const found = service.find(id);
    if (!found.ok) return fail(found.error);
    const content = [{ type: 'text', text: JSON.stringify({ id: found.record.id, at: found.record.at, scene: found.record.scene, note: found.record.note, path: found.record.path }, null, 2) }];
    if (found.exists) {
      try {
        content.push({ type: 'image', data: fs.readFileSync(found.record.path).toString('base64'), mimeType: 'image/png' });
      } catch { /* 图片读取失败不影响记录 */ }
    }
    return { content };
  }
);

server.tool(
  'album_control',
  '控制相册：pause 暂停自动生图、resume 恢复、off 关闭、on 开启。',
  { action: z.enum(['pause', 'resume', 'off', 'on']) },
  async ({ action }) => {
    if (action === 'pause') return text(service.pause());
    if (action === 'resume') return text(service.resume());
    return text(service.setEnabled(action === 'on'));
  }
);

await server.connect(new StdioServerTransport());
