<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><img src="https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/main/docs/images/desktop-pilot-2.5.2-video.png" alt="Play the 48-second Desktop Pilot 2.5.2 demo in Mandarin" width="800"></a>
</p>
<p align="center">
  <a href="https://github.com/user-attachments/assets/15dba4bd-09f7-4431-8a3d-8ee101220ffe"><strong>▶ Watch the demo · 48s · Mandarin with Chinese subtitles</strong></a> ·
  <a href="https://github.com/linkpain/dsh-desktop-pilot/releases/download/v2.5.2/Desktop-Pilot-2.5.2-CN.mp4">Download in 1080p</a>
</p>

# Desktop Pilot

**Pick a vision model and get step-by-step guidance on your Windows desktop.** Follow the highlights yourself or let Desktop Pilot act under your supervision.

[简体中文](README.md) · [DSH plugin on npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/4.4.9) · [Windows x64 download and checksum](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v4.4.9) · [Report a problem](https://github.com/linkpain/dsh-desktop-pilot/issues)

I built Desktop Pilot as an independent, open-source Windows assistant inspired by Skydive. Ask “Where do I click next?” and it can highlight a control on the screen you share. You choose the vision model and can stop a task with F9.

![Desktop Pilot in Guide mode with a sample book order](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/v4.4.9/docs/images/guide.png)

*The plugin UI above shows a simulated task on the included practice page.*

## Choose your edition

| | DeepSeek Harness plugin | Standalone Windows app |
| --- | --- | --- |
| Get started | Enable `dsh-desktop-pilot` in DSH. For a local bundle, extract the [plugin ZIP](https://github.com/linkpain/dsh-desktop-pilot/archive/refs/tags/v4.4.9.zip) and load the directory containing `cordis.patch.yml`. | Download the unsigned x64 EXE and its SHA-256 file. Verify the checksum before launching. Requires Windows 10 or 11, .NET Framework 4.8 and Windows PowerShell 5.1. |
| Models | Use your DSH providers or configure a compatible endpoint. | Supply an endpoint and model. DSH and Node.js are not required at runtime. |
| Input | Text, DSH speech recognition or realtime voice | Text, local Windows dictation, read-aloud and optional cloud voice drafts |

> **4.4.9 validation** The primary suite passed 94/100 controlled trials across both source engines. File selection passed 16/22 and form preview 16/16. Median time to first action was 19.508 seconds. Check selected files and form values before proceeding. [Report](VALIDATION.md)

### Try Office tasks

Open a sample workbook with a visible tab named 汇总. Try `标出 Excel 工作表「汇总」` in guide mode or `选中 Excel 标签「汇总」` in background mode. Selection requires one visible match and a verified state. With staged tasks enabled, try `在 Excel 读取单元格区域，然后在 Word 核对该单元格区域`. Review the range address before continuing. Check the destination and any formula warnings before pasting a table. After a timeout, verify the current selection before retrying.

**v4.4.9 · Desktop collaboration** Exercise a validated Excel range handoff to an unsaved Word document using an isolated, opt-in COM smoke test.

## Using 3.7

Use a standalone query such as “文件「demo.txt」选中了吗？” for local selection readback. Nine read-only regions include “只看右半屏：” for the right half and “只看中央：” for the center. These queries do not change an active screen share. In live mode “等一下” cancels queued actions. Resume from the plugin panel or grant a new EXE session. Use F9 for emergencies.

## Using 3.6

Start a separate read-only task with “只看右上角：” to send the top-right quarter of the selected display. Other corners use 左上角, 左下角 and 右下角. This does not restrict an already active live screen share. Use F9 to stop immediately. Exact background scroll commands support one to five steps. After a connection failure, a read-only recovery prompt can check the original window without repeating a write.

## Using 3.5

- In Guide mode, try “统计可见按钮” to count visible buttons or “指出最右侧的按钮” to locate the rightmost one. A short arrow follows a moving target.
- Optional review prompts can appear after two idle seconds in the same window following manual takeover. Check the screen before granting access again.
- Reselect the target after switching documents. Pages with identical titles can still be ambiguous. Partial voice transcripts may highlight controls without clicking them.

## Using 3.4

- Try “打开记事本” (open Notepad) or “切换到 Edge” (switch to Edge) as a new task in fast or economy routing with background or drive mode. Exact matches use the local route. Model setup and consent still apply. Compound requests may send screen images.
- During spoken guidance, correct a region with “标出左上角，不对，改成右下角” or remove the marker with “取消标记”. Partial transcripts only affect the guide. Standalone cloud dictation creates drafts.
- Review each stage before continuing. If another app takes focus unexpectedly after a workflow action, check the target before resuming.
- Inspect model wait time and desktop execution time separately. A selected input alone cannot prove that text was entered.

[Validation results and limitations](VALIDATION.md)

## Using 3.3

Enable control hints and choose auto, fast or economy routing. Try “统计可见按钮” to count recognized buttons locally. “标出输入框” in guide mode highlights up to four recognized fields. Matching queries avoid uploading the first frame. Other requests may use your chosen model. Startup timings include any time spent waiting for approval.

The optional Windows cloud voice button streams microphone audio to api.openai.com after explicit consent with a temporary key. Charges may apply. Use headphones for Windows read-aloud. Capture stops on focus loss or after two minutes. Check the draft before starting a task. Local Windows dictation remains available.

Use {{上一步日期}} for a validated date or {{上一步文件名}} for a simple filename when reviewing an explicit stage handoff.

Select **Stages** and separate independent goals with a comma and “then”. Review each step before continuing. For a ticket handoff, use the literal placeholder {{上一步编号}} in the next stage and verify the substituted ID before sharing. A guide can mark up to three comparison controls alongside a primary target. Windows dictation stays local and the DSH plugin can use a realtime service.

[Acceptance data and limitations](VALIDATION.md)

## Using 3.1

- Start a task by voice or text. In guide mode, follow the marker and manually confirm before the next screen check.
- Load a built-in draft or pin up to five eligible goals within the 30-entry archive. Only new entries after local storage opt-in survive a restart.
- Check selections and approval prompts in Office, browsers and code editors. A detected monitor change invalidates cached frames.
- Open settings for local diagnostics and manual upgrade guidance. See [validation](VALIDATION.md) for test boundaries.

## Desktop collaboration in 3.0

- Use Guide mode with control hints to follow a moving control. Losing its identity hides the highlight.
- Fast background mode can combine a virtual edit selection and typing after a fresh identity check. Test with the sample form first.
- In Native Live or paused Windows dictation, interim Chinese speech can mark a screen corner or the center. It cannot click or type. DSH batch recognition still waits for the whole utterance.
- First action timing starts at launch or resume and includes consent and model latency. First response timing measures a single model request.
- Idle sampling compares a small region locally. The model still receives full display frames. End sharing before switching between updated editions.

[Validation and limitations](VALIDATION.md)

## Planner strategies

Keep **standard** and leave optional IDs empty for single-model use. **Auto** routes short queries to a fast vision model. **Fast** prioritizes it on the first turn and shortens screen waits. **Economy** reduces repeated requests during idle waits. **Precise** requires a different vision model ID for an independent read-only check on a fresh frame. A backup handles eligible transient failures. Fast and backup models use the primary provider. Review can also use an independently authorized loopback endpoint for Ollama or LM Studio. This route receives task context and review images without the primary key. Manually test each candidate with a generated color chart. Tests may cost credits.

Use **loopback only** with a custom local Planner endpoint, such as Ollama or LM Studio. This disables plugin voice input. Check that your local service does not forward requests upstream. Windows local dictation remains available in the standalone edition.

A task's request limit includes retries and review. Token and estimated cost limits apply before the next call, so a response can overshoot. Enter one blended rate in cents per million tokens. Missing usage stops subsequent calls when a token or cost threshold is enabled. Actual billing depends on the provider.

## Voice recognition and interruption

Add another requirement to a paused voice draft, undo the last phrase, or resume after reviewing the change. Optional local announcements report every third step and the final status with the microphone off. Windows home dictation closes after 90 seconds without a new phrase. If audio queues back up, the plugin closes voice capture. Check the task separately or press F9 to stop.

- **Native Live** uses continuous listening. Speak over a reply or choose **Interrupt** to stop playback and discard pending actions from that reply. The microphone, screen sharing and any existing pause stay as they were. An action already sent may still take effect.
- **DSH speech recognition** lets you choose Chinese, English or the interface language with the mic off. Check which languages your provider supports. Recordings over 120 seconds and transcriptions that time out after 45 seconds are discarded.
- **Windows app** users can request a pause and dictate one edit with **打断并听写**. Check the draft before resuming. If recognition is uncertain, the app shows a suggestion for review only. Retry or type the edit.

### Review a voice command

Right-click the launcher or Shift-click to open the panel without turning on the microphone. With **Planner** and DSH speech recognition, enable **Review voice commands first** before listening. Each new task becomes a draft. Choose **Use draft**, correct the wording, then send it. Cancel pending recognition to stop the microphone. The preference is local and off by default. Your speech service still receives audio for transcription. Only the initiating window receives the unsubmitted draft.

With DSH speech recognition and **Planner**, use continuous listening or push-to-talk. Speech during a task requests a pause before transcription completes. Say “Add requirement, check the total first”, “Replace goal, find the pickup location” or “Handoff, I selected the store”. Select **Use draft**, review the text, then **Revise**. Say “Stop” to end the task. “Resume” still requires a click. Check the screen if an action was already in progress. At idle, speech can start a new task.

In **Native Live**, new turns can still act. Choose **Pause** to block actions or **Stop** to end screen sharing. The **Windows app** uses optional local dictation, editable drafts and read-aloud. Reading aloud turns the microphone off. Text input remains available without speech services.

Windows dictation can still miss short commands. See the [synthetic speech test results](https://github.com/linkpain/dsh-desktop-pilot/blob/v4.4.9/VALIDATION.md). Use F9 for an emergency stop and check dictated edits before submitting them.

## Continuing a task

Select **Stages** and enter two to eight independent goals, one per line (up to five for automatic splitting). Check the last result and the next goal at each pause. No later stage starts before you continue and consent again. The entire task shares 30 turns and 50 actions. Closing the process discards checkpoints.

- Select **Add a requirement** to keep your goal and supply a correction. After working manually, select **Hand off manual changes** and describe what you did. The assistant compares the foreground window and screen before continuing.
- **Task history** keeps up to 30 local timelines. Optional plaintext storage applies to future entries. Disabling it deletes the archive. Clear follow-up context separately. Loading a supported goal creates an editable draft, with no automatic execution.
- Choose **Reply** to clarify a question, or **Follow up** to ask about an earlier answer. A new task starts without history by default. Review the excerpts before you send them.
- To change direction, pause and choose **Edit previous goal**. Enter the complete replacement and select **Revise**. Existing actions stay in effect. The planner must select the input again before typing.
- The text planner keeps up to three goal and reply pairs in memory, capped at 360 characters per field. **Forget** clears local context and results. It cannot remove provider records or DSH attachments.
- Changing the model route, mode or display invalidates prior context and paused tasks. A running task keeps its original DSH model. Restarting DSH or changing the default model or screen layout requires fresh consent. Standalone accounts cannot share follow-up history across API keys.

## Cross-app tasks

- Name Notepad, Explorer, Chrome, Edge, Calculator, Paint, Excel, Word, PowerPoint or VS Code in a task. The last four require confirmation and support system-wide installations. The planner can open an app or switch windows, carry a short reference and check the new screen. If Windows blocks focus or the target is ambiguous, select the window yourself.
- Window activation accepts fixed app IDs only. It does not accept paths or arguments. Screen layout changes invalidate prior coordinates.
- Browser checks now cover nested scrolling and dialog boundaries in Chrome, Edge and WebView2.

## Try a task

1. Pick a vision model and run the image test. It sends a synthetic image and may consume credits. A model appearing in a catalog does not guarantee image support.
2. Choose **Planner** in the plugin, select **Guide** and pick a display. Close sensitive windows before sharing the screen.
3. Download and open the [local bookshop exercise](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/v4.4.9/docs/demo.html). Enter this instruction in Desktop Pilot.

   > Select in-store pickup (到店自提), turn on the pickup reminder (开启取书提醒), then stop at the order preview (预览订单).

4. Follow the guidance and ask Desktop Pilot to check each step. Look for **到店自提 · 取书提醒已开启** in the preview. The page uses sample data and sends no orders or messages.

Press **F9** to stop. Actions that already ran cannot be undone automatically.

## Controls and privacy

- Guide mode waits for you. Preview mode proposes actions. Background mode can use Windows UI Automation, though keyboard shortcuts can still reach the foreground window. Direct control uses real mouse and keyboard input.
- The planner checks the active dialog, rechecks targets after confirmation, and can review uncertain outcomes without repeating a write. Custom controls and unusual dialogs can still fool it.
- DSH saves screenshots sent to its models as attachments. Custom endpoints receive images directly. Even Guide and Preview need screen access. Stop a live session to end sharing, as muting the microphone or pausing actions may leave the screen stream active.
- Choose from Chat Completions, Responses, Claude Messages and Gemini GenerateContent. Local services such as Ollama and LM Studio require a model that can accept images.

## Verification and contributions

A live vision model read 18 random IDs in Notepad and selected the right file in Explorer in 16 of 18 trials. The model requested the switch and a test adapter confined it to a synthetic folder. Desktop Pilot checked the selection against Windows. The 17 scripted checks per browser measure native controls separately. Mixed-DPI hardware is still untested.

Run `npm run check` with Node.js 20 or newer. See the [validation log](VALIDATION.md) for the exact scope.

Found a case where the assistant picked the wrong control? [Open an issue](https://github.com/linkpain/dsh-desktop-pilot/issues/new) with the app, model, display scaling and steps to reproduce. Remove credentials and personal data first. If Desktop Pilot helps you, a **Star** makes the project easier for other Windows users to discover.

[MIT License](LICENSE) · Independent community project by linkpain, unaffiliated with DeepSeek or OpenAI.
