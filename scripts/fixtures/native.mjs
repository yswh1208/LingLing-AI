export const name = 'qq-tool-restrict';
export const inject = ['tools'];

// DSH 0.2 keeps `tools.restrict()` as a visibility mask. Prefer it over
// `tools.guard()` here: the old guard registration makes 0.2 request-extension
// preparation fail for this profile. The allow set is the same friend surface.
const allowed=new Set(['mcp__snowluma__qq_contact_teammate','mcp__snowluma__qq_status',"mcp__snowluma__qq_search_memes","mcp__snowluma__qq_preview_web_meme","mcp__snowluma__qq_collect_web_meme",'mcp__snowluma__qq_notebook','mcp__snowluma__qq_contact_lingling',
  'mcp__snowluma__qq_team_room',
  'mcp__snowluma__qq_get_self_image',
  'mcp__snowluma__qq_reply_missed_request',
  'mcp__snowluma__qq_check_missed_requests',
  'mcp__snowluma__qq_get_prompt',
  'mcp__snowluma__qq_get_unread_messages',
  'mcp__snowluma__qq_get_recent_messages',
  'mcp__snowluma__qq_get_message_detail',
  'mcp__snowluma__qq_get_message_images',
  'mcp__snowluma__qq_mark_read',
  'mcp__snowluma__qq_set_wake_config',
  'mcp__snowluma__qq_wait_for_messages',
  'mcp__snowluma__qq_send_advanced',
  'mcp__snowluma__qq_say',
  'mcp__snowluma__qq_send_private_message',
  'mcp__snowluma__qq_send_voice',
  'mcp__snowluma__qq_send_photo',
  'mcp__snowluma__studio_library',
  'mcp__snowluma__studio_compose',
  'mcp__snowluma__schedule_view',
  'mcp__snowluma__schedule_current',
  'mcp__snowluma__schedule_adjust',
  'mcp__snowluma__schedule_toggle',

  'mcp__snowluma__qq_list_photos',
  'mcp__snowluma__qq_send_poke',
  'mcp__snowluma__qq_memory_append',
  'mcp__snowluma__qq_memory_update',
  'mcp__snowluma__qq_memory_query',
  'mcp__snowluma__qq_memory_remove',
  'mcp__snowluma__qq_memory_clear',
  'mcp__snowluma__recall_companion_memory',
  'mcp__snowluma__remember_companion_memory',
  'mcp__snowluma__qq_search_chat_archive',
  'mcp__snowluma__qq_get_archived_image',
  'mcp__snowluma__qq_list_stickers',
  'mcp__snowluma__qq_get_sticker_image',
  'mcp__snowluma__qq_send_sticker',
  'mcp__snowluma__qq_collect_sticker',
  'search_meme_wiki',
  'mcp__web-search-safe__web_search',
  'mcp__web-search-safe__web_fetch'
]);

export function apply(ctx) {
  const allow = [...allowed];
  try {
    if (ctx?.tools && typeof ctx.tools.restrict === 'function') {
      const dispose = ctx.tools.restrict({ allow });
      return typeof dispose === 'function' ? dispose : undefined;
    }
  } catch (error) {
    console.error('[qq-tool-restrict] restrict failed:', error?.message ?? error);
  }
  // Fail closed for QQ sessions: if the 0.2 mask is unavailable, do not expose
  // local/admin tools just to keep the chat alive.
  if (ctx?.tools && typeof ctx.tools.guard === 'function') {
    return ctx.tools.guard((exec) => allowed.has(exec?.name) ? undefined : '普通好友会话只允许当前聊天、独立记忆与只读联网工具');
  }
  throw new Error('No tool restriction API; refuse QQ persona startup');
}
