// Local suggestions never authorize sending a previous transcript.
export function suggestIntent(input, awaitingReply = false) {
  const text = String(input ?? '').trim().slice(0, 2001).toLowerCase()
  if (!text || text.length > 2000) return 'new'
  if (/^(?:请)?(?:取消|停下|停止|终止|算了|不做了)(?:(?:当前|这个|本次)?任务)?[！。!！.]?$|^(?:cancel|stop)(?: (?:this |the )?task)?[!.]?$/.test(text)) return 'cancel'
  if (/^(?:新任务|另外一件事|重新开始|换个任务|new task\b|start over\b)/.test(text)) return 'new'
  if (/^(?:再帮我|还要|顺便|补充|再加|同时|接着|继续|另外还|also\b|additionally\b|continue\b)/.test(text)) return 'supplement'
  if (/(?:刚才|上(?:一)?(?:个|轮|次|面)|这个编号|它的|该文件|为什么|what about\b|previous\b|that (?:one|file|number)\b)/.test(text)) return 'follow'
  return awaitingReply && text.length <= 80 && !/^(?:打开|启动|查找|新建|open |launch |create |find )/.test(text) ? 'reply' : 'new'
}

// Only whole utterances control a task. All other edits stay local for review.
export function speechDirective(input) {
  const text = input.trim()
  const control = text.replace(/[。！.!，,]+$/u, '').trim()
  if (suggestIntent(control) === 'cancel' || /^(?:急停|紧急停止|stop now)$/i.test(control)) return { kind: 'stop' }
  if (/^(?:请)?(?:暂停(?:一下|任务)?|等一下|先等等|pause|hold on)$/i.test(control)) return { kind: 'pause' }
  if (/^(?:请)?(?:继续(?:执行|任务)?|恢复执行|resume|continue)$/i.test(control)) return { kind: 'resume' }
  const prefix = /^(改为|改成|替换目标|补充要求|追加要求|补充|追加|交接|replace goal\b|add requirement\b|handoff\b)[\s，,：:。]*/i.exec(text)
  const revision = !prefix ? 'append' : /^(?:交接|handoff)/i.test(prefix[1]) ? 'handoff'
    : /^(?:改|替换|replace)/i.test(prefix[1]) ? 'replace' : 'append'
  return { kind: 'draft', revision, text: prefix ? text.slice(prefix[0].length).trim() : text }
}
