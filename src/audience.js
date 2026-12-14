import {fixedAudience} from './team/binding.js';
import { parseConversationKey, PERSONA_CONTACT_QQ } from './persona-routes.js';

// Internal mailbox access still authenticates the current role at the endpoint.

export const FRIEND_TOOLS = new Set(['qq_search_memes','qq_preview_web_meme','qq_collect_web_meme','qq_notebook','qq_contact_lingling','qq_team_room','qq_get_self_image','qq_check_missed_requests','qq_reply_missed_request','qq_get_prompt','qq_get_unread_messages','qq_get_recent_messages','qq_get_message_detail','qq_get_message_images','qq_mark_read','qq_set_wake_config','qq_wait_for_messages','qq_send_message','qq_send_private_message','qq_send_voice','qq_send_photo','qq_list_photos','qq_send_poke','qq_memory_append','qq_memory_update','qq_memory_query','qq_memory_remove','qq_memory_clear','recall_companion_memory','remember_companion_memory','qq_search_chat_archive','qq_get_archived_image','qq_list_stickers','qq_get_sticker_image','qq_send_sticker','qq_collect_sticker']);
export function audienceFor(key,cfg){
  const fixed=fixedAudience(key,cfg);if(fixed)return fixed;
  const parsed=parseConversationKey(key);
  if(!parsed)throw Error('invalid conversation key');
  const owner='private:'+String(cfg.ownerQQ??'');
  if(parsed.kind==='private'&&parsed.id===String(cfg.ownerQQ??''))return {kind:'owner',role:null,preset:null};
  // Identity access is mandatory; disabling profiles must never expose the owner's persona.
  if(parsed.persona && !(parsed.kind==='private' && parsed.id===PERSONA_CONTACT_QQ && parsed.persona==='xiayizhou'))throw Error('角色不允许用于此联系人');
  if(parsed.kind==='private'&&parsed.id===PERSONA_CONTACT_QQ&&parsed.persona==='xiayizhou')return {kind:'friend',role:'xiayizhou',preset:'xiayizhou'};
  const role='dafeiyu-friend';
  const preset='dafeiyu-friend';
  if(!/^[a-zA-Z0-9_-]+$/.test(role)||!/^[a-zA-Z0-9_-]+$/.test(preset))throw Error('invalid friend profile');
  return {kind:'friend',role,preset};
}
export class AcceptedFriends {
  constructor(){this.ids=new Set();this.expires=0;}
  update(rows,now=Date.now()){if(!Array.isArray(rows))throw Error('invalid friend list');this.ids=new Set(rows.map(r=>String(r?.user_id??'')).filter(x=>/^[1-9]\d*$/.test(x)));this.expires=now+600000;}
  has(id,now=Date.now()){return now<this.expires&&this.ids.has(String(id));}
}
