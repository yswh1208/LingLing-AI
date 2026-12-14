// 学习失败归因分类测试：只做标签，不放宽门槛、不改变重试规则。
// 运行：node scripts/test-learn-failkinds.mjs
import { classifyFailReason } from '../src/leisure/learn/store.js';

let failed = 0;
const check = (name, got, want) => { const ok = got === want; if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  got=${got} want=${want}`); };

check('缺少真实来源', classifyFailReason('理解失败：单句缺少真实评论来源'), 'missing_source');
check('回复关系不成立', classifyFailReason('理解失败：评论直接回复关系不成立'), 'relation_invalid');
check('质量自相矛盾', classifyFailReason('理解失败：模型自己判定过于通用或重复，却仍标采用'), 'quality_rejected');
check('无字幕', classifyFailReason('读内容失败：该视频没有字幕'), 'no_subtitle');
check('无评论', classifyFailReason('该视频没有评论'), 'no_comments');
check('预算等待', classifyFailReason('请求额度等待'), 'budget');
check('模型错误', classifyFailReason('理解失败：缺少模型 Key'), 'model');
check('网络错误', classifyFailReason('理解失败：fetch failed'), 'network');
check('超时算网络', classifyFailReason('理解失败：请求超时'), 'network');
check('未知归类为 other', classifyFailReason('说不清的原因'), 'other');

console.log(failed === 0 ? '\n全部通过' : `\n失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);
