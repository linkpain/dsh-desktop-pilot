# Desktop Pilot

**Pick a vision model and get step-by-step guidance on your Windows desktop.** Follow the highlights yourself or let Desktop Pilot act under your supervision.

[简体中文](README.md) · [DSH plugin on npm](https://www.npmjs.com/package/dsh-desktop-pilot/v/2.4.11) · [Windows x64 download and checksum](https://github.com/linkpain/dsh-desktop-pilot/releases/tag/standalone-v2.4.11) · [Report a problem](https://github.com/linkpain/dsh-desktop-pilot/issues)

I built Desktop Pilot as an independent, open-source Windows assistant inspired by Skydive. Ask “Where do I click next?” and it can highlight a control on the screen you share. You choose the vision model and can stop a task with F9.

![Desktop Pilot in Guide mode with a sample book order](https://raw.githubusercontent.com/linkpain/dsh-desktop-pilot/v2.4.11/docs/images/guide.png)

*The plugin UI above shows a simulated task on the included practice page.*

## Choose your edition

| | DeepSeek Harness plugin | Standalone Windows app |
| --- | --- | --- |
| Get started | Enable `dsh-desktop-pilot` in DSH. For a local bundle, extract the [plugin ZIP](https://github.com/linkpain/dsh-desktop-pilot/archive/refs/tags/v2.4.11.zip) and load the directory containing `cordis.patch.yml`. | Download the unsigned x64 EXE and its SHA-256 file. Verify the checksum before launching. Requires Windows 10 or 11, .NET Framework 4.8 and Windows PowerShell 5.1. |
| Models | Use your DSH providers or configure a compatible endpoint. | Supply an endpoint and model. DSH and Node.js are not required at runtime. |
| Input | Text and optional voice services | Text |

## Continuing a task in 2.4.11

**2.4.11** · Review up to 30 local timelines. A small set of simple goals can be loaded as drafts for manual execution. Optional plaintext storage applies to future entries only. Turning it off clears the archive.

**2.4.10** · Describe your manual changes at a pause. After renewed consent the planner compares the screen and foreground window, then checks progress against the original goal.

**2.4.9** · Enter two to five independent goals, one per line. Review each completed stage and consent again before continuing. In-memory checkpoints share a total of 30 turns and 50 actions.

**2.4.8** · The background planner can change approach twice after a confirmed pre-dispatch failure. Repeated attempts on the same screen stop for review. Uncertain writes are never retried automatically.

**2.4.7** · While paused, add a correction without retyping the goal. A fresh plan retains completed steps and budget usage. Replace remains the default.

**2.4.6** · Recent summaries share a size limit and prioritize the latest turn. Preview up to two extra references per turn before following up.

**2.4.5** · Local hints distinguish questions, replies, additions and fresh tasks. Choose Follow up to include context. Type “cancel task” while paused to end that task.

- Choose **Reply** to clarify a question, or **Follow up** to ask about an earlier answer. A new task starts without history by default. Review the excerpts before you send them.
- To change direction, pause and choose **Edit previous goal**. Enter the complete replacement and select **Revise**. Existing actions stay in effect. The planner must select the input again before typing.
- The text planner keeps up to three goal and reply pairs in memory, capped at 360 characters per field. **Forget** clears local context and results. It cannot remove provider records or DSH attachments.
- Changing the model route, mode or display invalidates prior context and paused tasks. A running task keeps its original DSH model. Restarting DSH or changing the default model or screen layout requires fresh consent. Standalone accounts cannot share follow-up history across API keys.

## Cross-app tasks

- Name Notepad, Explorer, Chrome, Edge, Calculator or Paint in a task. The planner can open an app or switch windows, carry a short reference and check the new screen. If Windows blocks focus or the target is ambiguous, select the window yourself.
- Window activation accepts fixed app IDs only. It does not accept paths or arguments. Screen layout changes invalidate prior coordinates.
- Browser checks now cover nested scrolling and dialog boundaries in Chrome, Edge and WebView2.

## Try a task

1. Pick a vision model and run the image test. It sends a synthetic image and may consume credits. A model appearing in a catalog does not guarantee image support.
2. Choose **Planner** in the plugin, select **Guide** and pick a display. Close sensitive windows before sharing the screen.
3. Download and open the [local bookshop exercise](https://github.com/linkpain/dsh-desktop-pilot/raw/refs/tags/v2.4.11/docs/demo.html). Enter this instruction in Desktop Pilot.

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
