import path from 'node:path';
export function assetMatchesPersona(asset,persona){
 return ['lingling','feiyu','xiayizhou'].includes(persona) && asset?.persona===persona && (persona!=='xiayizhou'||asset.kind!=='role_life_photo'||(asset.identityReview?.status==='approved'&&asset.identityReview?.version>=2));
}
export function selfImagePath(root,persona){
 if(persona==='xiayizhou')return path.join(root,'assets','xiayizhou-reference.png');
 if(persona==='lingling'||persona==='feiyu')return path.join(root,'assets','deepseek娘.png');
 throw Error('未知角色，不能借用其他角色形象');
}
