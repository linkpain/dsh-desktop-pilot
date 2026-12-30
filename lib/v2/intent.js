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
  // Normalize only the control phrase. Keep case, line breaks and punctuation
  // in dictated filenames and the user's actual goal.
  const control = text.normalize('NFKC').replace(/[。！.!，,]+$/u, '').trim()
    .replace(/^(?:请[ ,]*|please[, ]+)/i, '').replace(/[ \t]+/g, ' ')
    .replace(/(?<=[\u3400-\u9fff]) +(?=[\u3400-\u9fff])/gu, '')
  if (suggestIntent(control) === 'cancel' || /^(?:急停|紧急停止|stop now)$/i.test(control)) return { kind: 'stop' }
  if (/^(?:先别点(?:击)?|先别提交|先别发送|别按回车|撤销确认|取消这次操作|先别动|先别保存|先别删除|先别打开|别再点了|停手|停一下|先停一下|先暂停|暂停操作)$/u.test(control)) return {kind:'pause'}
  if (/^(?:暂停(?:一下|任务|当前任务)?|等一下|先等等|pause(?: (?:the )?task)?|hold on)$/i.test(control)) return { kind: 'pause' }
  if (/^(?:继续(?:执行|任务)?|恢复执行|(?:resume|continue)(?: (?:the )?task)?)$/i.test(control)) return { kind: 'resume' }
  if (/^(?:是|是的|确认|允许|同意|批准|拒绝|不同意|不允许|好(?:的)?|yes|no|ok(?:ay)?|approve|allow|confirm|deny)$/i.test(control)) {
    return { kind: 'confirmation' }
  }
  // Drop the stop phrase only for an explicit replacement. Keep the
  // dictated payload byte-for-byte (including filenames and quoted text).
  const change = /^(?:请\s*)?(?:先别(?:点击?|提交|保存|删除|发送|打开)|别按回车|别再点了|停手|先别动)[\s，,。！!；;：:]*?(?:把(?:任务|目标))?改(?:成|为)[\s，,：:]*(\S[\s\S]*)$/u.exec(text)
  if (change) return {kind:'draft',revision:'replace',text:change[1]}
  const prefix = /^(?:(?:等一下|暂停一下|先停一下|先等等|不对|还是|actually\b|wait\b)[\s，,。:：]*)?(?:请[ ，,]*|please[, ]+)?(把目标改成|把任务改成|把刚才的目标换成|重新改为|改一下目标|目标改为|改为|改成|换成|替换目标|补充要求|追加要求|还要|补充|追加|再帮我|顺便帮我|另外还要|再加一条|我已手动完成|交接|instead\b|change (?:the )?goal to\b|also\b|replace (?:the )?goal\b(?: with\b)?|add (?:a )?requirement\b|hand[ -]?off\b)[\s，,：:。]*/i.exec(text)
  const revision = !prefix ? 'append' : /^(?:交接|我已手动完成|hand[ -]?off)/i.test(prefix[1]) ? 'handoff'
    : /^(?:改|重新改|把刚才|把任务|把目标|目标改|换成|替换|replace|instead|change)/i.test(prefix[1]) ? 'replace' : 'append'
  return { kind: 'draft', revision, text: prefix ? text.slice(prefix[0].length).trim() : text }
}

// Advisory only. Never translate a partial transcript into an action.
export function previewSpeech(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return ''
  const draft = speechDirective(text.trim())
  if (draft.kind === 'confirmation') return '需手动确认'
  if (draft.kind === 'stop') return '等待完整停止口令'
  if (draft.kind !== 'draft') return '等待完整口令'
  if (draft.revision === 'replace') return '准备替换目标'
  if (draft.revision === 'handoff') return '准备交接复核'
  return /^(?:补充|追加|另外|再帮我|还要|顺便|also\b|add\b)/i.test(text.trim()) ? '准备补充要求' : ''
}

// Parse only complete region names. A retraction clears an earlier preview
// even while the replacement is still being transcribed.
export function markerIntent(input) {
  const text = String(input ?? '').trim()
  if (text.length > 120) return ''
  if (/^(?:取消标记|清除标记|不要标了|别标了)[。！!？?]?$/.test(text)) return 'clear'
  if (!/^(?:请)?(?:先)?(?:标出|指出|圈出)/.test(text)) return ''
  const parts = text.split(/(?:不对[，, ]*)?(?:改成|换成|改为|应该是|改到)|不对|取消|不要|别标/)
  if (parts.length > 1) {
    const replacement = /^(?:[，, ]*)(?:标出|指出|圈出)?(?:屏幕)?(左上角|右上角|左下角|右下角|中央|中心|正上方|正下方|左侧|右侧)[。！!，, ]?$/.exec(parts.at(-1))
    if (/取消|不要|别标/.test(text) || !replacement) return 'clear'
    return '标出' + replacement[1]
  }
  return /^(?:请)?(?:先)?(?:标出|指出|圈出)(?:屏幕)?(?:左上角|右上角|左下角|右下角|中央|中心|正上方|正下方|左侧|右侧)(?:(?:再|和|、|然后|，再|，然后)(?:标出|指出|圈出)?(?:左上角|右上角|左下角|右下角|中央|中心|正上方|正下方|左侧|右侧)){0,3}/.exec(text)?.[0] || ''
}
