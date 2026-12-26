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
