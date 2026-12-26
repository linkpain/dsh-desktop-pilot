# Desktop Pilot

Desktop Pilot adds voice and text desktop control to DeepSeek Harness on Windows. Planner rechecks the screen after each change. Native Live uses a separate realtime model.

## Planner checkpoints and local history

Use the text Planner for multi-stage tasks. Enter two to five independent goals on separate lines. Every stage needs fresh consent. Pausing lets you replace the goal, append a requirement or describe your manual work. The next screen check uses the original goal for a handoff. Keep credentials and verification codes out of both goals and handoff notes.

Follow-up summaries stay in the current process. Task history is managed separately. It keeps at most 30 entries with up to 50 action categories and timestamps per entry. A limited set of simple goals can be loaded as new drafts. Optional plaintext storage writes future entries to a file ending in `history.json` next to the settings file. Profiles can show activity across model changes. Turning off persistence clears the local archive. Provider records and DSH attachments are separate.

## Use

Drag the **Start** button from the bottom right to move it. Its position is saved locally. When voice is available, click **Start** to listen continuously. Open the panel from the waveform to type or use push-to-talk. With `brainMode=native` (the default) and Realtime connected, voice and typed instructions go directly to the realtime session, which uses only `act`/`say`; otherwise the STT/Planner path is used. Speech during a Planner task requests a pause before transcription completes. Review a proposed addition, replacement or handoff before resuming. “Stop” ends the task. Spoken replies cannot grant consent. In Native Live, speaking interrupts playback and invalidates stale actions. Subsequent turns can still act. Click the red **Stop** button at any time, or press **F9** / double-press **Esc** on the desktop to stop immediately. Each command is limited to 50 actions and 30 turns; duplicate actions within one turn are dropped. Closing the page or disabling the plugin stops the helper process. Open **Settings → Desktop Pilot** in DSH to switch brain mode, execution mode, Realtime backend, models and keys, privacy options, monitor and emergency key, and to inspect usage. The first capture is gated by explicit consent; L3 high-risk actions require confirmation in the HUD and are rejected when no confirming UI exists. With takeover enabled, mouse or keyboard input pauses actions until you click Resume.

The model must accept image input. When both Realtime and DSH speech recognition are unavailable, **Start** opens the text panel and focuses the input. Press Enter to run or Shift + Enter for a new line. The capture/control monitor is selected in settings (primary by default); verify negative coordinates and multi-monitor layouts before relying on them. Password entry, payments, deletion, sending messages, installations and privileged actions should be confirmed by you first; the prompt asks the model to pause with `ask_user`, and the safety gate independently requires confirmation for L3 actions.

## Custom models and takeover

In Models and keys, open DSH planner model. Search by provider, name or ID and save your choice. Text-only and unknown entries stay selectable. A model advertised as text-only must pass the vision test before screen sharing. You can also use a custom Chat Completions, Responses, Claude Messages or Gemini GenerateContent endpoint. Choose a preset and enter a dedicated key, then fetch models or type an ID. Test before saving to check image input and JSON with a synthetic four-color image. DSH models use host credentials and save the test image as an attachment. Tests may incur fees. Each custom task asks for consent before sending instructions and images directly to the endpoint without creating DSH attachments.

Use `guide` to follow one step at a time. After acting, click **Done, check screen** to get a fresh observation. Optional control hints share IDs, roles and positions only. The HUD displays a plan when the model supplies one.

Pausing Planner releases capture. Resume starts with a fresh observation. Pausing Realtime actions keeps screen sharing on. Mute only disables microphone input. Stop ends the session.

## Privacy and safety

- On the DSH route, each frame goes to your selected DSH model and is saved as a DSH attachment. DSH does not delete those attachments automatically. The continuous-capture ring buffer lives only in Host process memory. The overlay is local-only and is excluded from the plugin's own screen captures; it does not read screen content.
- Audio is captured only while listening continuously or holding push-to-talk, then streamed as 16 kHz PCM chunks over the same-origin WebSocket. In Native Live with Realtime connected, PCM goes directly to the selected Gemini Live / OpenAI Realtime provider and screen frames go to the same session (not stored as DSH attachments); otherwise DSH's batch `speechToText` service assembles an utterance into an in-memory WAV. The plugin does not save audio to disk. Realtime output audio is sent to the HUD as binary frames and played through WebAudio (`ttsEnabled`, on by default); transcripts are still shown.
- Settings and privacy options live in `~/.dsh/dsh-desktop-pilot/settings.json`; Gemini/OpenAI API keys are stored through the DSH `credentials` service (falling back to process environment variables), never in the settings file, and the settings page only shows configured/source/masked. The local usage ledger (`usage.json`) stores aggregated tokens/requests/duration/cost only, with no content.
- Password fields are filled black in captures and their UIA names become `[password field]`; sensitive windows such as Bitwarden, 1Password, KeePass and banking apps are blocked before a frame is emitted. Hidden or non-standard password controls may be missed; do not treat this as a substitute for review.
- The plugin has no third-party runtime dependency or telemetry.
- This is not a sandbox: L3 and optionally L2 actions require confirmation, but not every ordinary click prompts; background mode is also not a security boundary (ordinary clicks do not automatically switch to `drive`, background text entry stops if ValuePattern is unavailable, and keyboard/chord actions still use real input). Usage amounts are local estimates and are not calibrated against real provider bills (left for M6). Use it only with instructions and screens you are willing to share with your model provider, and watch what it does.

See the [project guide](https://github.com/linkpain/dsh-desktop-pilot/blob/main/README.en.md) and [validation log](https://github.com/linkpain/dsh-desktop-pilot/blob/main/VALIDATION.md) for setup and test coverage.
