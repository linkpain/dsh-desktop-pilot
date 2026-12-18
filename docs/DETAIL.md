# Desktop Pilot

Desktop Pilot adds a small voice-and-text HUD to DeepSeek Harness on Windows. Say or type one instruction; the plugin takes a screenshot, asks your configured default vision-capable DSH model for the next safe mouse or keyboard action, performs it, and looks again. It is a supervised screenshot-by-screenshot assistant, not a continuous video or realtime audio system.

## Use

Open the **Desktop Pilot** pill at the bottom-right, then press the microphone button to record an instruction (up to 30 seconds) or type one in the text box. Click the red **Stop** button at any time, or press **F9** on the desktop to stop immediately. Each command is limited to 10 steps. Closing the page or disabling the plugin stops the helper process.

The model must accept image input. Speech recognition is optional: typing still works when the DSH speech service is unavailable. Only the primary screen is captured and controlled. Password entry, payments, deletion, sending messages, installations and privileged actions should be confirmed by you first; the prompt asks the model to pause with `ask_user` for those cases.

## Privacy and safety

- Screenshots are sent to your configured DSH default model and saved as DSH attachments. DSH does not delete those attachments automatically.
- Audio is sent to your configured DSH speech-to-text provider. The raw WAV is not saved by this plugin.
- The plugin ships no third-party runtime dependency, makes no extra network request, and has no telemetry.
- This is not a sandbox or a per-click approval dialog. Use it only with instructions and screens you are willing to share with your model provider, and watch what it does.

See the repository README for the full action list, architecture, limitations and test commands.
