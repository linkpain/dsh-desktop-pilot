using System;
using System.Collections.Generic;
using System.Globalization;
using System.Speech.Recognition;
using System.Speech.Recognition.SrgsGrammar;
using System.Speech.Synthesis;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;

// UI-thread commands and callbacks, serialized device work off the dispatcher.
// A change of owner invalidates both queued events and pending device opens.
sealed class PilotSpeech : IDisposable {
    public event Action Detected, Changed;
    public event Action<string> Recognized, Uncertain, Problem, Partial;
    // A rejected hypothesis is a hint for manual review only. It never enters
    // the draft or command callbacks, even if the suggested text is a control.
    public event Action<string> RejectedCandidate, SignalHint;
    internal static string SignalAdvice(AudioSignalProblem problem) {
        switch(problem) {
            case AudioSignalProblem.TooSoft:return "声音偏轻，请靠近麦克风。";
            case AudioSignalProblem.TooLoud:return "声音过强，请降低输入音量。";
            case AudioSignalProblem.TooNoisy:return "背景声较大，建议使用耳麦。";
            default:return "";
        }
    }
    public bool Listening { get; private set; }
    public bool Speaking { get; private set; }

    interface IDevice : IDisposable {
        void Listen(Func<bool> live, Action detected, Action<string> partial, Action<string,float> words, Action<string> rejected, Action<string> advice, Action failed);
        void Speak(Func<bool> live, string text, Action<bool> finished);
    }

    readonly Action<Action> post, queue;
    readonly Func<IDevice> create;
    Task tail = Task.FromResult(0);
    IDevice device;
    int generation;
    // Accessed only on the serialized audio worker.
    long quietUntil;
    string lastPlayback;
    long echoDeadline;
    bool PlaybackTail(string value) {
        if (System.Diagnostics.Stopwatch.GetTimestamp()>echoDeadline || String.IsNullOrEmpty(lastPlayback)) return false;
        string phrase=value.Trim();
        return phrase.Length>=6 && String.Equals(phrase,lastPlayback,StringComparison.OrdinalIgnoreCase);
    }
    bool outputDevice;
    bool disposed;

    public PilotSpeech() {
        var dispatcher = Dispatcher.CurrentDispatcher;
        post = callback => {
            if (!dispatcher.HasShutdownStarted)
                dispatcher.BeginInvoke(DispatcherPriority.Input, callback);
        };
        queue = work => {
            tail = tail.ContinueWith(_ => work(), CancellationToken.None,
                TaskContinuationOptions.None, TaskScheduler.Default);
        };
        // Delay touching System.Speech until an explicit voice command.
        create = () => new WindowsDevice();
    }

    PilotSpeech(Action<Action> dispatch, Action<Action> schedule, Func<IDevice> factory) {
        post = dispatch;
        queue = schedule;
        create = factory;
    }

    public void Start() {
        if (!disposed && !Listening) Switch(true, null);
    }
    public void Speak(string text) {
        if (disposed || String.IsNullOrWhiteSpace(text)) return;
        text = text.Trim();
        if (text.Length > 600) text = text.Substring(0, Char.IsHighSurrogate(text[599]) ? 599 : 600);
        Switch(false, text);
    }
    public void Interrupt() { if (Speaking) Stop(); }
    public void Stop() {
        if (!disposed && (Speaking || Listening)) Switch(false, null);
    }
    public void Dispose() {
        if (disposed) return;
        disposed = true;
        Switch(false, null);
    }

    void Switch(bool listen, string text) {
        int ticket = Interlocked.Increment(ref generation);
        Func<bool> live = () => ticket == Volatile.Read(ref generation);
        Action<Action> deliver = callback => {
            if (live()) post(() => { if (live()) callback(); });
        };
        Action<bool> finish = failed => deliver(() => {
            Stop();
            if (failed && !disposed && !Speaking && !Listening && Problem != null)
                Problem(listen ? "本机语音识别不可用，已切回文字。请检查 Windows 语音包和麦克风权限。"
                               : "本机朗读不可用，请查看文字结果。");
        });
        Listening = listen;
        Speaking = text != null;
        queue(() => {
            if (!live()) return;
            try {
                // The previous device must be closed before opening the other direction.
                // In particular, playback cannot feed commands back into the recognizer.
                Release();
                // Let the loudspeaker tail drain off the UI thread. A cancelled
                // transition must not reopen capture after this delay.
                if (listen) {
                    long delay=quietUntil-System.Diagnostics.Stopwatch.GetTimestamp();
                    if(delay>0) Thread.Sleep((int)Math.Ceiling(delay*1000.0/System.Diagnostics.Stopwatch.Frequency));
                }
                if (!live() || (!listen && text == null)) return;
                device = create();
                outputDevice = !listen;
                if (listen) {
                    string previous=null;
                    device.Listen(live,
                        () => deliver(() => { if (Detected != null) Detected(); }),
                        draft => {
                            if(String.IsNullOrWhiteSpace(draft) || draft.Length>2000 || PlaybackTail(draft))return;
                            string part=draft.Trim();
                            if(previous==part)return;
                            previous=part;
                            deliver(() => { if (Partial != null) Partial(part); });
                        },
                        (value, confidence) => {
                            previous=null;
                            if(value!=null && PlaybackTail(value)) {
                                deliver(() => { if(SignalHint!=null)SignalHint("疑似扬声器回声，请重新说出指令或改用文字。"); });
                                return;
                            }
                            if (!(confidence >= 0f && confidence <= 1f) || value == null || value.Length > 2000) return;
                            if (confidence < 0.45f || String.IsNullOrWhiteSpace(value)) {
                                // A tentative phrase may only be reviewed in the idle editor.
                                deliver(() => { if (Uncertain != null) Uncertain(confidence >= 0.15f ? value.Trim() : ""); });
                            } else {
                                deliver(() => { if (Recognized != null) Recognized(value.Trim()); });
                            }
                        },
                        hint => deliver(() => {
                            if (!String.IsNullOrWhiteSpace(hint) && RejectedCandidate != null)
                                RejectedCandidate(hint);
                            else if (Uncertain != null) Uncertain("");
                        }),
                        advice => deliver(() => { if(SignalHint != null)SignalHint(advice); }),
                        () => finish(true));
                } else {
                    lastPlayback=text.Trim();
                    device.Speak(live, text, finish);
                }
            } catch {
                try { Release(); } catch { }
                finish(true);
            }
        });
        if (!disposed && Changed != null) Changed();
    }

    void Release() {
        var previous = device;
        device = null;
        if (previous != null) {
            previous.Dispose();
            if (outputDevice) echoDeadline=System.Diagnostics.Stopwatch.GetTimestamp()+System.Diagnostics.Stopwatch.Frequency;
            if (outputDevice) quietUntil=System.Diagnostics.Stopwatch.GetTimestamp()+System.Diagnostics.Stopwatch.Frequency*15/100;
        }
    }

    // Constrained command-only grammars can turn "do not stop" into "stop".
    // Retain free dictation, adding just a US vowel and devoiced final /z/
    // variant of "pause". Keep the built-in pronunciation as the default.
    static bool LoadUSCommands(SpeechRecognitionEngine recognizer, string[] commands) {
        try {
            var choices = new SrgsOneOf();
            foreach (var command in commands) choices.Add(new SrgsItem(command));
            choices.Add(new SrgsItem(new SrgsToken("pause") { Pronunciation = "p aa s" }));
            // Allow a reduced vowel in the second word of the two-word
            // command. The complete phrase and action threshold still apply.
            var stopTask = new SrgsItem("stop");
            stopTask.Add(new SrgsToken("task") { Pronunciation = "t ah s k" });
            choices.Add(stopTask);
            var grammar = new SrgsDocument(new SrgsRule("controls", choices)) {
                Culture = recognizer.RecognizerInfo.Culture, PhoneticAlphabet = SrgsPhoneticAlphabet.Sapi
            };
            recognizer.LoadGrammar(new Grammar(grammar) { Name = "commands", Priority = 1 });
        } catch (NotSupportedException) { return false; }
          catch (InvalidOperationException) { return false; }
          catch (ArgumentException) { return false; }
          catch (System.Runtime.InteropServices.COMException) { return false; }
        // Let the recognizer report borderline CFG matches. DispatchConfidence
        // retains the original action threshold. Only drafts and the reminder
        // to manually click Resume may use a score in the 50-60 band.
        try {
            const string key = "CFGConfidenceRejectionThreshold";
            if (Convert.ToInt32(recognizer.QueryRecognizerSetting(key)) == 60)
                recognizer.UpdateRecognizerSetting(key, 50);
        } catch (NotSupportedException) { }
          catch (InvalidOperationException) { }
          catch (ArgumentException) { }
          catch (System.Runtime.InteropServices.COMException) { }
        return true;
    }

    internal static float DispatchConfidence(string grammar, string text, float confidence) {
        if (grammar == "commands" || grammar == "edit") {
            float threshold = grammar == "edit" || text == "continue" ? 0.50f : 0.60f;
            if (confidence < threshold) return 0f;
        }
        // Free dictation may contain controls too. Use a conservative
        // substring check; only the worker decides whether a whole phrase
        // is actually a stop. Preserve tentative text for the idle editor.
        if (confidence < 0.60f && !String.IsNullOrEmpty(text)) {
            string joined = Regex.Replace(text.Normalize(NormalizationForm.FormKC), @"\s+", "");
            if (Regex.IsMatch(joined, "stop|cancel|停止|终止|停下|急停|算了|不做了|取消",
                              RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                return Math.Min(confidence, 0.44f);
        }
        return confidence;
    }

    // Keep general dictation available on recognizers that lack mixed grammars.
    internal static void LoadGrammars(SpeechRecognitionEngine recognizer) {
        recognizer.LoadGrammar(new DictationGrammar());
        CultureInfo culture = recognizer.RecognizerInfo.Culture;
        string lang = culture.TwoLetterISOLanguageName;
        if (lang != "zh" && lang != "en") return;
        bool zh = lang == "zh";
        var commands = zh ? new[] { "暂停", "暂停一下", "停止任务", "停止", "急停", "继续" }
                          : new[] { "pause", "stop", "stop task", "resume", "continue" };
        var edits = zh ? new[] { "补充", "改为", "交接" }
                       : new[] { "add requirement", "replace goal", "handoff" };
        foreach (bool edit in new[] { false, true }) {
            if (!edit && culture.Name == "en-US" && LoadUSCommands(recognizer, commands)) continue;
            try {
                var phrase = new GrammarBuilder { Culture = culture };
                phrase.Append(new Choices(edit ? edits : commands));
                if (edit) phrase.AppendDictation();
                recognizer.LoadGrammar(new Grammar(phrase) { Name = edit ? "edit" : "commands", Priority = 1 });
            } catch (NotSupportedException) { }
              catch (InvalidOperationException) { }
              catch (ArgumentException) { }
              catch (System.Runtime.InteropServices.COMException) { }
        }
    }

    internal static string ReviewHint(RecognitionResult result) {
        if (result == null || result.Alternates.Count == 0) return "";
        var best = result.Alternates[0];
        string grammar = best.Grammar == null ? "" : best.Grammar.Name;
        if (grammar != "commands" && grammar != "edit") return "";
        if (!(best.Confidence > 0f) || String.IsNullOrWhiteSpace(best.Text)) return "";
        var text = best.Text.Trim();
        if (text.Length <= 64) return text;
        return text.Substring(0, Char.IsHighSurrogate(text[63]) ? 63 : 64) + "…";
    }

    sealed class WindowsDevice : IDevice {
        SpeechRecognitionEngine input;
        SpeechSynthesizer output;

        static int Priority(RecognizerInfo info) {
            var locale = CultureInfo.CurrentUICulture;
            if (info.Culture.Name == locale.Name) return 0;
            if (info.Culture.TwoLetterISOLanguageName == locale.TwoLetterISOLanguageName) return 1;
            return info.Culture.TwoLetterISOLanguageName == "zh" ? 2 : 3;
        }

        public void Listen(Func<bool> live, Action detected, Action<string> partial, Action<string,float> words, Action<string> rejected, Action<string> advice, Action failed) {
            var installed = new List<RecognizerInfo>(SpeechRecognitionEngine.InstalledRecognizers());
            installed.Sort((a,b) => Priority(a).CompareTo(Priority(b)));
            foreach (var info in installed) {
                if (!live()) return;
                try {
                    input = new SpeechRecognitionEngine(info);
                    LoadGrammars(input);
                    break;
                } catch {
                    if (input != null) input.Dispose();
                    input = null;
                }
            }
            if (input == null) throw new InvalidOperationException();
            input.InitialSilenceTimeout = TimeSpan.Zero;
            input.EndSilenceTimeout = TimeSpan.FromMilliseconds(350);
            input.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(600);
            input.AudioSignalProblemOccurred += (sender,e) => {
                string hint=SignalAdvice(e.AudioSignalProblem);
                if(live() && hint.Length>0)advice(hint);
            };
            input.SpeechDetected += delegate { detected(); };
            input.SpeechHypothesized += (sender, e) => {
                if (live() && e.Result != null) partial(e.Result.Text);
            };
            input.SpeechRecognitionRejected += (sender, e) => {
                if (live()) rejected(ReviewHint(e.Result));
            };
            input.SpeechRecognized += (sender, e) => {
                var result = e.Result;
                if (live() && result != null)
                    words(result.Text, DispatchConfidence(result.Grammar == null ? "" : result.Grammar.Name,
                        result.Text, result.Confidence));
            };
            // A continuous session should only end in response to Stop. An unexpected
            // device exit must visibly return control to the text UI.
            input.RecognizeCompleted += delegate { failed(); };
            if (!live()) return;
            input.SetInputToDefaultAudioDevice();
            if (live()) input.RecognizeAsync(RecognizeMode.Multiple);
        }

        public void Speak(Func<bool> live, string text, Action<bool> finished) {
            if (!live()) return;
            output = new SpeechSynthesizer();
            output.SpeakCompleted += (sender, e) => finished(e.Cancelled || e.Error != null);
            if (!live()) return;
            output.SetOutputToDefaultAudioDevice();
            if (live()) output.SpeakAsync(text);
        }

        public void Dispose() {
            if (input != null) {
                try { input.RecognizeAsyncCancel(); } catch { }
                try { input.SetInputToNull(); } catch { }
                input.Dispose();
            }
            if (output != null) {
                try { output.SpeakAsyncCancelAll(); } catch { }
                try { output.SetOutputToNull(); } catch { }
                output.Dispose();
            }
        }
    }

    // Offline exercise for the packaged --self-test. No audio endpoints are opened.
    sealed class FakeDevice : IDevice {
        public Action Detected, Failed;
        public Action<string,float> Words;
        public Action<string> Rejected, Draft;
        public Action<bool> Finished;
        public bool Closed, Broken;
        public void Listen(Func<bool> live, Action detect, Action<string> partial, Action<string,float> words, Action<string> rejected, Action<string> advice, Action fail) {
            if (Broken) throw new InvalidOperationException();
            Detected = detect; Draft=partial; Words = words; Rejected = rejected; Failed = fail;
        }
        public void Speak(Func<bool> live, string text, Action<bool> finish) { Finished = finish; }
        public void Dispose() { Closed = true; }
    }

    public static PilotSpeech ForRenderTest() {
        return new PilotSpeech(work => work(), work => work(), () => new FakeDevice());
    }

    public static bool SelfTest() {
        if(SignalAdvice(AudioSignalProblem.TooSoft).Length==0 ||
           SignalAdvice(AudioSignalProblem.None)!="")return false;
        if (DispatchConfidence("", "Please, STOP now.", 0.59f) >= 0.45f ||
            DispatchConfidence("", "请 停 止 任 务。", 0.59f) >= 0.45f ||
            DispatchConfidence("", "Ｃａｎｃｅｌ", 0.59f) >= 0.45f ||
            DispatchConfidence("", "检查任务", 0.52f) < 0.45f ||
            DispatchConfidence("commands", "stop", 0.59f) != 0f ||
            DispatchConfidence("commands", "continue", 0.53f) < 0.50f ||
            DispatchConfidence("commands", "continue", 0.49f) != 0f ||
            DispatchConfidence("edit", "replace goal", 0.49f) != 0f) return false;
        var ui = new Queue<Action>();
        var jobs = new Queue<Action>();
        Action drain = () => {
            while (jobs.Count > 0 || ui.Count > 0)
                (jobs.Count > 0 ? jobs : ui).Dequeue()();
        };
        FakeDevice active = null;
        bool broken = false, overlap = false;
        int onsets = 0, problems = 0;
        string received = "", tentative = "";
        var voice = new PilotSpeech(ui.Enqueue, jobs.Enqueue, () => {
            if (active != null && !active.Closed) overlap = true;
            return active = new FakeDevice { Broken = broken };
        });
        voice.Detected += () => onsets++;
        voice.Recognized += text => received += text;
        int hints = 0, uncertainties = 0;
        voice.RejectedCandidate += text => { if (text == "停止") hints++; };
        voice.Uncertain += text => { tentative += text; uncertainties++; };
        voice.Problem += message => problems++;
        voice.Start(); voice.Stop(); drain();
        if (active != null || voice.Listening) return false;
        voice.Start(); drain();
        var mic = active;
        int previews=0;
        voice.Partial+=s=>previews++;
        mic.Draft("测试");mic.Draft(" 测试 ");mic.Draft(new String('a',2001));drain();
        if(previews!=1)return false;
        mic.Detected(); mic.Words("noise", 0.1f); mic.Words("停止任务", 0.28f); mic.Words(" 一 ", 0.9f);
        mic.Detected(); mic.Words("二", 0.8f); drain();
        if (onsets != 2 || received != "一二" || tentative != "停止任务") return false;
        mic.Rejected("停止"); drain();
        if (hints != 1 || uncertainties != 2 || received != "一二") return false;
        mic.Rejected(""); drain();
        if (hints != 1 || uncertainties != 3 || received != "一二") return false;
        mic.Rejected("停止");
        mic.Detected(); mic.Words("late", 1);
        voice.Speak("本机播报内容。"); drain();
        if (!mic.Closed || !voice.Speaking || voice.Listening) return false;
        var speaker = active;
        mic.Failed(); mic.Words("echo", 1);
        speaker.Finished(false);
        voice.Start(); drain();
        if (!speaker.Closed || voice.Speaking || !voice.Listening) return false;
        active.Words("本机播报内容。",1);drain();
        if(received!="一二")return false;
        active.Failed(); drain();
        if (!active.Closed || voice.Listening || problems != 1) return false;
        broken = true;
        voice.Start(); drain();
        if (!active.Closed || voice.Listening || problems != 2) return false;
        voice.Speak("interrupt"); drain();
        voice.Interrupt(); drain();
        if (!active.Closed || voice.Speaking) return false;
        voice.Speak("complete"); drain(); active.Finished(false); drain();
        if (!active.Closed || voice.Speaking || voice.Listening) return false;
        broken = false;
        // Many start/cancel cycles must leave no pending callbacks able to
        // mutate the next task, including late results from disposed devices.
        for(int i=0;i<500;i++) {
            voice.Start(); drain();
            var stale=active;
            voice.Stop(); drain();
            if(!stale.Closed || voice.Listening)return false;
            stale.Words("late",1); drain();
        }
        voice.Start(); drain(); active.Words("late", 1);
        voice.Dispose(); voice.Start(); drain();
        return !overlap && active.Closed && !voice.Listening && !voice.Speaking
            && hints == 1 && uncertainties == 3 && problems == 2 && onsets == 2 && received == "一二";
    }
}
