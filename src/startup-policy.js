export function assertCompanionStartup(config,exists){
 if(String(config.ownerQQ)!=='9001000004')throw Error('Management account must remain the authorized owner.');
 if(config.allowAllWhenEmpty===true||!Array.isArray(config.allow?.groups)||config.allow.groups.length)throw Error('Unrestricted access and group chat remain disabled.');
 const users=config.allow?.private;if(!Array.isArray(users)||!users.some(id=>String(id)==='9001000004')||users.some(id=>!/^\d+$/.test(String(id))))throw Error('Invalid private-chat access list.');
 const others=users.some(id=>String(id)!=='9001000004')||config.friendAccess?.acceptedFriends===true;
 if(others){const p=config.conversationProfiles;if(p?.enabled!==true||p.friendRole!=='dafeiyu-friend'||p.friendPreset!=='dafeiyu-friend')throw Error('Other accounts require the isolated fish persona and restricted preset.');for(const file of ['roles/dafeiyu-friend.md','guest-preset/agent.cordis.yml','guest-preset/qq-tool-restrict.mjs'])if(!exists(file))throw Error('Required isolated friend profile is missing: '+file);}
 return true;
}
