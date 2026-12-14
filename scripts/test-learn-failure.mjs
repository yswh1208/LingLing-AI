// 学习失败分类与当日排除的隔离测试（不连 B 站、不写真实 state）。
// 运行：node scripts/test-learn-failure.mjs
import { issueState } from '../src/leisure/learn/store.js';

let failed = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  got=${got} want=${want}`);
};

check('无字幕 → 跳过（不再重试）', issueState({ reason: '读内容失败：该视频没有字幕', attempts: 1 }), 'skipped');
check('没有评论 → 跳过', issueState({ reason: '读评论失败：该视频没有评论', attempts: 1 }), 'skipped');
check('评论区为空 → 跳过', issueState({ reason: '评论区为空', attempts: 1 }), 'skipped');
check('预算不足 → 等待', issueState({ reason: '请求已达上限', attempts: 1 }), 'waiting');
check('普通失败 1 次 → 可重试', issueState({ reason: '理解失败：fetch failed', attempts: 1 }), 'failed');
check('普通失败 3 次 → 耗尽', issueState({ reason: '理解失败：fetch failed', attempts: 3 }), 'exhausted');

console.log(failed === 0 ? '\n全部通过' : `\n失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);
